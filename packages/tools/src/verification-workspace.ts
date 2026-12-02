import type {ToolPort, VerificationDispatch, VerificationWorkspaceObservation} from '@cosmew/contracts';
import {workspaceFingerprintDigest, type WorkspaceFingerprint} from '@cosmew/workspace';
import {join} from 'node:path';
import {readDecision, type ToolDispatcherOptions} from './context';
import {lessonPaths} from './lesson-evidence';

interface Tracker {
  last?: WorkspaceFingerprint;
  activeTools: number;
  backgroundExited?: boolean;
  pending: Promise<unknown>;
}

/** One serial observation stream per enabled turn, shared by shell receipts and host checkpoints. */
export class VerificationWorkspace {
  private readonly turns = new WeakMap<VerificationDispatch, Tracker>();

  constructor(
    private readonly options: ToolDispatcherOptions,
    private readonly readOracle: NonNullable<ToolPort['verificationOracle']>,
  ) {}

  private tracker(dispatch: VerificationDispatch, workspace: NonNullable<VerificationDispatch['workspace']>) {
    const existing = this.turns.get(dispatch);
    if (existing) return existing;
    const tracker: Tracker = {pending: Promise.resolve(), activeTools: 0};
    this.turns.set(dispatch, tracker);
    const owner = this.options.sessionId?.();
    const unsubscribe = owner
      ? this.options.commands?.observeBackgroundTasks?.(event => {
          if (event.type !== 'task.finished' || event.parentSessionId !== owner) return;
          if (tracker.activeTools) tracker.backgroundExited = true;
          else void this.observe(dispatch).catch(() => {});
        })
      : undefined;
    if (unsubscribe) workspace.signal.addEventListener('abort', unsubscribe, {once: true});
    return tracker;
  }

  beginTool(dispatch: VerificationDispatch): (() => void) | undefined {
    if (!dispatch.workspace || !this.options.workspaceFingerprint || dispatch.workspace.signal.aborted) return;
    const tracker = this.tracker(dispatch, dispatch.workspace);
    tracker.activeTools++;
    return () => {
      if (--tracker.activeTools === 0 && tracker.backgroundExited) {
        tracker.backgroundExited = false;
        void this.observe(dispatch).catch(() => {});
      }
    };
  }

  async observe(dispatch: VerificationDispatch, appliedPaths: readonly string[] = []) {
    await this.sample(dispatch, appliedPaths, true);
  }

  shell(dispatch: VerificationDispatch) {
    return this.sample(dispatch, [], false);
  }

  private sample(
    dispatch: VerificationDispatch,
    appliedPaths: readonly string[],
    journal: boolean,
  ): Promise<VerificationWorkspaceObservation | undefined> {
    const workspace = dispatch.workspace;
    const port = this.options.workspaceFingerprint;
    if (!workspace || !port || workspace.signal.aborted) return Promise.resolve(undefined);
    const tracker = this.tracker(dispatch, workspace);
    const next = tracker.pending.then(async () => {
      if (workspace.signal.aborted) return;
      const before = tracker.last;
      const prior = before ?? workspace.previous();
      const pins = workspace.pinnedOracles();
      const paths = [...new Set(pins.map(pin => pin.path))];
      const restored = !before && workspace.restoredPins?.();
      let current: WorkspaceFingerprint;
      try {
        current = await port.capture(restored ? [...paths, ...restored] : paths, this.readOracle, workspace.signal);
      } catch {
        current = {coverage: 'unavailable', digest: '', records: new Map(), oracles: new Map()};
      }
      if (workspace.signal.aborted) return;
      const comparable = current.coverage === 'complete' || current.coverage === 'partial';
      const workspaceDigest = comparable
        ? workspaceFingerprintDigest(current.gitDigest, current.coverage, current.oracles, paths)
        : undefined;
      const restoredDigest =
        restored && comparable
          ? workspaceFingerprintDigest(current.gitDigest, current.coverage, current.oracles, [...restored])
          : undefined;
      tracker.last = current;

      const changed = new Set<string>();
      const reopenedBaseline =
        !!(
          !before &&
          prior &&
          'workspaceDigest' in prior &&
          prior.workspaceDigest &&
          restoredDigest &&
          restoredDigest !== prior.workspaceDigest
        ) ||
        (!before && !!prior?.gitDigest && prior.gitDigest !== current.gitDigest);
      let unknown = reopenedBaseline;
      if (prior?.gitDigest && current.gitDigest && prior.gitDigest !== current.gitDigest) {
        if (before?.gitDigest) {
          for (const path of new Set([...before.records.keys(), ...current.records.keys()]))
            if (before.records.get(path) !== current.records.get(path)) changed.add(path);
          unknown = before.head !== current.head;
        }
      }
      for (const [path, pin] of current.oracles) {
        const previous = before?.oracles.get(path);
        if (previous === undefined) {
          if (
            pins.some(
              accepted =>
                accepted.path === path &&
                accepted.status !== 'modified' &&
                (accepted.digest !== pin?.digest || accepted.canonicalPath !== pin?.canonicalPath),
            )
          )
            changed.add(path);
        } else if (
          pin?.digest !== previous?.digest ||
          pin?.canonicalPath !== previous?.canonicalPath ||
          (current.coverage === 'complete' && before?.coverage === 'complete' && pin?.metadata !== previous?.metadata)
        ) {
          changed.add(path);
        }
      }
      for (const path of appliedPaths) changed.delete(path);
      const visible = [...changed].filter(
        path => readDecision(this.options, path, join(this.options.workspace.root, path)).effect === 'allow',
      );
      const changedPaths = lessonPaths(visible.sort(), this.options.redact);
      const coverageChanged = prior && prior.coverage !== current.coverage;
      const observation: VerificationWorkspaceObservation = {
        workspace: {
          coverage: current.coverage,
          ...(current.gitDigest ? {gitDigest: current.gitDigest} : {}),
          ...(workspaceDigest ? {workspaceDigest} : {}),
          ...(reopenedBaseline ? {reopenedBaseline: true} : {}),
          ...(unknown || changedPaths.length !== changed.size ? {pathsIncomplete: true} : {}),
        },
        ...(unknown || changed.size || coverageChanged ? {unscopedChange: true, changedPaths} : {}),
      };
      if (
        journal &&
        (!prior ||
          prior.gitDigest !== current.gitDigest ||
          workspace.previous()?.workspaceDigest !== workspaceDigest ||
          observation.unscopedChange)
      )
        workspace.record(observation);
      return observation;
    });
    tracker.pending = next.catch(() => {});
    return next;
  }
}
