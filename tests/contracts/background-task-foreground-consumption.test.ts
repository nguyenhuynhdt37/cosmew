import {afterEach, expect, test} from 'bun:test';
import {existsSync, mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {BackgroundTask, BackgroundTaskEvent, CommandRuntime} from '@cosmew/contracts';
import {NativeCommandRuntime} from '@cosmew/tools';
import {BackgroundTasks} from '../../apps/cli/src/bootstrap/background-tasks';

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

const nativeTest = test.skipIf(process.platform !== 'darwin' || !existsSync('/usr/bin/sandbox-exec'));

function waitFor<T>(predicate: () => T | undefined, timeoutMs = 5000): Promise<T> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const poll = () => {
      const value = predicate();
      if (value !== undefined) return resolve(value);
      if (Date.now() >= deadline) return reject(new Error('Timed out waiting for condition'));
      setTimeout(poll, 10);
    };
    poll();
  });
}

test('BackgroundTasks suppresses <task-notification> when foregroundConsumed is true while persisting history and notifying listeners', () => {
  const saved: {sessionId: string; task: BackgroundTask}[] = [];
  const delivered: {sessionId: string; text: string}[] = [];
  const observed: BackgroundTaskEvent[] = [];
  const tasks = new BackgroundTasks({
    runtime: () => ({id: 'stub', label: 'Stub'}) as unknown as CommandRuntime,
    history: {
      save: (sessionId, task) => saved.push({sessionId, task}),
      list: () => [],
    },
    currentSession: () => 'session-1',
    redact: text => text,
    deliver: (sessionId, text) => {
      delivered.push({sessionId, text});
      return 'queued';
    },
  });
  tasks.observe(event => observed.push(event));

  const baseTask: BackgroundTask = {
    id: 'task-fg',
    kind: 'shell',
    description: 'echo fg',
    status: 'running',
    startedAt: new Date().toISOString(),
    outputTail: '',
  };
  tasks.accept({type: 'task.started', task: baseTask, parentSessionId: 'session-1'});
  tasks.accept({
    type: 'task.finished',
    task: {...baseTask, status: 'done', exitCode: 0, outputTail: 'fg-out'},
    parentSessionId: 'session-1',
    foregroundConsumed: true,
  });

  expect(delivered).toHaveLength(0);
  expect(saved.at(-1)?.task).toMatchObject({id: 'task-fg', status: 'done', exitCode: 0, outputTail: 'fg-out'});
  expect(observed.at(-1)).toMatchObject({
    type: 'task.finished',
    parentSessionId: 'session-1',
    foregroundConsumed: true,
  });
  expect(observed.at(-1)?.delivery).toBeUndefined();

  // Normal background exit without foreground consumption still delivers <task-notification>.
  const bgTask: BackgroundTask = {
    id: 'task-bg',
    kind: 'shell',
    description: 'echo bg',
    status: 'running',
    startedAt: new Date().toISOString(),
    outputTail: '',
  };
  tasks.accept({type: 'task.started', task: bgTask, parentSessionId: 'session-1'});
  tasks.accept({
    type: 'task.finished',
    task: {...bgTask, status: 'done', exitCode: 0, outputTail: 'bg-out'},
    parentSessionId: 'session-1',
  });
  expect(delivered).toHaveLength(1);
  expect(delivered[0]!.text).toContain('<task-notification>');
  expect(delivered[0]!.text).toContain('task-bg');
  expect(observed.at(-1)?.delivery).toBe('queued');
});

nativeTest(
  'NativeCommandRuntime + BackgroundTasks suppresses duplicate <task-notification> when write_stdin collects exit, but notifies on idle background exit or aborted write_stdin',
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-bg-fg-')));
    const runtime = new NativeCommandRuntime({workspaceRoot: root});
    cleanup.push(
      () => runtime.shutdown(),
      () => rmSync(root, {recursive: true, force: true}),
    );

    const saved = new Map<string, BackgroundTask[]>();
    const delivered: {sessionId: string; text: string}[] = [];
    const observed: BackgroundTaskEvent[] = [];
    const tasks = new BackgroundTasks({
      runtime: () => runtime,
      history: {
        save: (sessionId, task) => {
          const list = saved.get(sessionId) ?? [];
          const idx = list.findIndex(t => t.id === task.id);
          if (idx >= 0) list[idx] = task;
          else list.push(task);
          saved.set(sessionId, list);
        },
        list: sessionId => saved.get(sessionId) ?? [],
      },
      currentSession: () => 'owner-session',
      redact: text => text,
      deliver: (sessionId, text) => {
        delivered.push({sessionId, text});
        return 'queued';
      },
    });
    runtime.observeBackgroundTasks(event => tasks.accept(event, runtime));
    tasks.observe(event => observed.push(event));

    // 1. write_stdin directly receives exit outcome -> no duplicate <task-notification>.
    const fgStart = await runtime.run({
      command: 'sleep 0.2; echo FG_DONE',
      cwd: root,
      timeoutMs: 10_000,
      yieldTimeMs: 40,
      maxOutputBytes: 16_000,
      taskSessionId: 'owner-session',
    });
    expect(fgStart.kind).toBe('running');
    const fgId = fgStart.sessionId!;
    const fgEnd = await runtime.writeStdin(fgId, '', 3000);
    expect(fgEnd.kind).toBe('exited');
    expect(fgEnd.exitCode).toBe(0);
    expect(fgEnd.output).toContain('FG_DONE');
    await waitFor(() => observed.find(e => e.type === 'task.finished' && e.task.id === fgId));
    expect(delivered).toHaveLength(0);
    expect(tasks.list('owner-session').find(t => t.id === fgId)).toMatchObject({status: 'done', exitCode: 0});

    // 2. Background command exits freely while nobody is polling write_stdin -> delivers <task-notification>.
    const bgStart = await runtime.run({
      command: 'sleep 0.2; echo BG_DONE',
      cwd: root,
      timeoutMs: 10_000,
      yieldTimeMs: 40,
      maxOutputBytes: 16_000,
      taskSessionId: 'owner-session',
    });
    expect(bgStart.kind).toBe('running');
    const bgId = bgStart.sessionId!;
    const quickPoll = await runtime.writeStdin(bgId, '', 10);
    expect(quickPoll.kind).toBe('running');
    await waitFor(() => delivered.find(d => d.text.includes(bgId)));
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.text).toContain('<task-notification>');

    // 3. write_stdin interrupted with SIGTERM directly returns exit -> no duplicate <task-notification>.
    const termStart = await runtime.run({
      command: 'sleep 30',
      cwd: root,
      timeoutMs: 10_000,
      yieldTimeMs: 40,
      maxOutputBytes: 16_000,
      taskSessionId: 'owner-session',
    });
    expect(termStart.kind).toBe('running');
    const termId = termStart.sessionId!;
    const termEnd = await runtime.writeStdin(termId, '', 3000, undefined, 'SIGTERM');
    expect(termEnd.kind).toBe('exited');
    await waitFor(() => observed.find(e => e.type === 'task.finished' && e.task.id === termId));
    expect(delivered).toHaveLength(1);
    expect(tasks.list('owner-session').find(t => t.id === termId)?.status).toBe('stopped');

    // 4. Aborted write_stdin leaves consumingForeground cleared so subsequent exit delivers <task-notification>.
    const abortStart = await runtime.run({
      command: 'sleep 0.25; echo AFTER_ABORT',
      cwd: root,
      timeoutMs: 10_000,
      yieldTimeMs: 40,
      maxOutputBytes: 16_000,
      taskSessionId: 'owner-session',
    });
    expect(abortStart.kind).toBe('running');
    const abortId = abortStart.sessionId!;
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 40);
    await expect(runtime.writeStdin(abortId, '', 3000, controller.signal)).rejects.toThrow();
    await waitFor(() => delivered.find(d => d.text.includes(abortId)));
    expect(delivered).toHaveLength(2);
  },
  30000,
);
