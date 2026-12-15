import {FutrynError, type SessionRecord, type UndoInput, type UndoRedoOutcome} from '@cosmew/contracts';
import {isSecretFile} from '@cosmew/security';
import type {CheckpointRestore} from '@cosmew/tools';
import {
  buildUndoPreview,
  failure,
  findUndoCandidate,
  lookupSession,
  matchesPrompt,
  nothingToUndo,
  stillAtRevision,
  storedHistory,
  type HistoryPorts,
  type UndoCandidate,
} from './one-step-shared';

function validateUndoTarget(ports: HistoryPorts, target: UndoCandidate, input: UndoInput): UndoRedoOutcome | null {
  if (input.checkpointId && target.id !== input.checkpointId) {
    return failure('HISTORY_CHANGED', 'The conversation changed. Open /undo again.');
  }
  const scope = input.scope ?? 'both';
  if (scope === 'both' && target.changes.some(change => change.unrestorable || isSecretFile(change.path))) {
    return failure(
      'FILES_UNAVAILABLE',
      'Secret files cannot be restored because checkpoints omit their contents. Undo the conversation only.',
    );
  }
  if (scope === 'both' && !buildUndoPreview(ports, target).canRestoreFiles) {
    return failure('FILES_UNAVAILABLE', 'Some file changes can’t be restored. Undo the conversation only.');
  }
  return null;
}

function resolveUndoPrefix(owner: SessionRecord, target: UndoCandidate) {
  const history = storedHistory(owner);
  const prompt =
    target.startRevision === undefined
      ? history[target.conversationIndex]
      : history.find(message => message.revision > target.startRevision! && matchesPrompt(message, target));
  const draft = matchesPrompt(prompt, target) ? prompt!.content : target.prompt;
  const messages =
    target.messages.length === target.conversationIndex
      ? target.messages
      : target.startRevision === undefined
        ? history.slice(0, target.conversationIndex)
        : history.filter(message => message.revision <= target.startRevision!);
  return {prompt, draft, messages};
}

function publishUndoFork(params: {
  ports: HistoryPorts;
  current: SessionRecord;
  owner: SessionRecord;
  target: UndoCandidate;
  sessionId: string;
  scope: NonNullable<UndoInput['scope']>;
  messages: ReturnType<typeof resolveUndoPrefix>['messages'];
  intent: string;
}): string {
  const {ports, current, owner, target, sessionId, scope, messages, intent} = params;
  const {db, workspace, checkpoints, conversations} = ports;
  try {
    return db
      .transaction(() => {
        if (!stillAtRevision(conversations, current) || !stillAtRevision(conversations, owner)) {
          throw new FutrynError('POLICY');
        }
        const fork = conversations.create(current.selection);
        conversations.bindWorkspace(fork, workspace);
        const revision = conversations.copyContextPrefix(fork, owner.id, messages);
        checkpoints.recordRewind(target.id, sessionId, fork, 'undo:' + scope);
        checkpoints.publishUndo(intent, fork, revision);
        return fork;
      })
      .immediate();
  } catch (error) {
    checkpoints.abandonRestore(intent);
    throw error;
  }
}

function formatUndoRestoreFailure(code: string | undefined): UndoRedoOutcome {
  if (code === 'CHECKPOINT_CONFLICT') {
    return failure(code, 'The files changed. Open /undo again to review your options.');
  }
  if (code === 'PARTIAL_APPLY') {
    return failure(code, 'Undo stopped after restoring some files. The conversation is unchanged.');
  }
  return failure(
    code ?? 'RESTORE_FAILED',
    'Undo could not restore files. Check permissions or try conversation-only undo.',
  );
}

export async function executeOneStepUndo(
  ports: HistoryPorts,
  sessionId: string,
  input: UndoInput,
  signal?: AbortSignal,
): Promise<UndoRedoOutcome> {
  ports.assertIdle(sessionId);
  signal?.throwIfAborted();
  const target = findUndoCandidate(ports, sessionId);
  if (!target) return nothingToUndo();

  const invalid = validateUndoTarget(ports, target, input);
  if (invalid) return invalid;

  const scope = input.scope ?? 'both';
  const current = lookupSession(ports.conversations, sessionId);
  ports.validateSelection(current.selection);
  const owner = current.id === target.sessionId ? current : lookupSession(ports.conversations, target.sessionId);
  const {prompt, draft, messages} = resolveUndoPrefix(owner, target);

  let intent: string | undefined;
  let next: string | undefined;
  const persist = (changes: CheckpointRestore['changes']) => {
    const stillValid =
      !signal?.aborted &&
      stillAtRevision(ports.conversations, current) &&
      stillAtRevision(ports.conversations, owner) &&
      ports.checkpoints.acceptsRedo(changes);
    if (!stillValid) return false;
    ports.validateSelection(current.selection);
    intent = ports.checkpoints.stageUndo(ports.workspace, {
      checkpointId: target.id,
      sourceSessionId: sessionId,
      sourceRevision: current.revision,
      changes,
    });
    return true;
  };
  const publish = () => {
    next = publishUndoFork({ports, current, owner, target, sessionId, scope, messages, intent: intent!});
  };

  if (scope === 'conversation' || target.changes.length === 0) {
    if (!persist([])) return failure('HISTORY_CHANGED', 'The conversation changed. Open /undo again.');
    publish();
  } else {
    const result = await ports.restore(
      target.id,
      {
        changes: target.changes,
        trustedRootsOnly: true,
        beforeWrite: persist,
        afterWrite: output => {
          if (!intent) return;
          if (output.status === 'ok') publish();
          else if (output.code === 'PARTIAL_APPLY') ports.checkpoints.abandonRestore(intent);
          else ports.checkpoints.dropRedo(intent);
        },
      },
      signal,
    );
    if (!next) return formatUndoRestoreFailure(result.code);
  }

  const learnedLesson = prompt && ports.onUndo?.(owner, prompt.revision, target.id);
  return {restored: true, sessionId: next, draft, ...(learnedLesson ? {learnedLesson} : {})};
}
