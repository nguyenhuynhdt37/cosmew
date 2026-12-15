import {expect, spyOn, test} from 'bun:test';
import {Database} from 'bun:sqlite';
import {PassThrough} from 'node:stream';
import type {BackgroundTask, CommandRuntime} from '@cosmew/contracts';
import {SqliteBackgroundTaskHistory} from '@cosmew/persistence';
import {BackgroundTasks} from '../../apps/cli/src/runtime/background-tasks';
import {TerminalStringFilter} from '../../apps/tui/src/platform/input/terminal-input';
import {observeTerminalBackground, queryTerminalBackground} from '../../apps/tui/src/theme/terminal-background';

test('the renderer owns OSC replies and a late background report still updates the theme once', () => {
  const received: unknown[] = [];
  let handler: ((data: string) => void) | undefined;
  const stop = observeTerminalBackground(
    callback => {
      handler = callback;
      return () => {
        handler = undefined;
      };
    },
    sequence => received.push(sequence),
    value => received.push(value),
  );
  expect(received).toEqual(['\x1b]11;?\x07']);
  handler?.('\x1b]52;unrelated\x07');
  expect(received).toHaveLength(1);
  handler?.('\x1b]11;#abcdef\x1b\\');
  expect(received).toEqual(['\x1b]11;?\x07', [171, 205, 239]]);
  expect(handler).toBeUndefined();
  stop();
});

test('background output batches keep the latest tail and commit completion before delivery', () => {
  using db = new Database(':memory:');
  db.exec(
    'CREATE TABLE background_task_history(conversation TEXT,id TEXT,updated_at TEXT,data TEXT, PRIMARY KEY(conversation,id))',
  );
  const history = new SqliteBackgroundTaskHistory(db, text => text);
  const previous = process.env.COSMEW_OPT_RUNTIME;
  try {
    for (const enabled of [false, true]) {
      process.env.COSMEW_OPT_RUNTIME = enabled ? 'on' : 'off';
      const parent = String(enabled);
      const task: BackgroundTask = {
        id: 'cmd',
        kind: 'shell',
        status: 'running',
        description: 'logs',
        startedAt: '2026-01-01',
        outputTail: '',
      };
      let publications = 0;
      const registry = new BackgroundTasks({
        runtime: () => ({}) as CommandRuntime,
        history,
        currentSession: () => parent,
        redact: text => text.replaceAll('PRIVATE', '[REDACTED]'),
        deliver: sessionId => {
          expect(history.list(sessionId)[0]).toMatchObject({status: 'done', outputTail: '[REDACTED] final'});
          return 'queued';
        },
      });
      registry.observe(() => publications++);
      const save = spyOn(history, 'save');
      registry.accept({type: 'task.started', task});
      for (let i = 1; i <= 30; i++)
        registry.accept({type: 'task.updated', task: {...task, outputTail: 'progress ' + i}});
      const afterBurst = publications;
      registry.flushUpdates();
      expect(publications - afterBurst).toBe(enabled ? 1 : 0);
      expect(history.list(parent)[0]?.outputTail).toBe('progress 30');
      expect(publications).toBe(enabled ? 2 : 31);
      expect(save).toHaveBeenCalledTimes(enabled ? 2 : 31);
      save.mockRestore();
      registry.accept({type: 'task.updated', task: {...task, outputTail: 'obsolete'}});
      registry.accept({type: 'task.finished', task: {...task, status: 'done', outputTail: 'PRIVATE final'}});
      registry.flushUpdates();
      expect(history.list(parent)[0]).toMatchObject({status: 'done', outputTail: '[REDACTED] final'});
    }
  } finally {
    if (previous === undefined) delete process.env.COSMEW_OPT_RUNTIME;
    else process.env.COSMEW_OPT_RUNTIME = previous;
  }
});

test('fast OSC handoff preserves a control sequence already split across the renderer boundary', async () => {
  const stdin = Object.assign(new PassThrough(), {isTTY: true, setRawMode() {}});
  const stdout = Object.assign(new PassThrough(), {isTTY: true});
  try {
    const probe = queryTerminalBackground({stdin, stdout}, 1, 0);
    stdin.write('a\x1b]11;rgb:ff/ff/ff\x1b');
    expect(await probe).toBeUndefined();
    stdin.write('\\b');
    await Bun.sleep(0);
    const rendererFilter = new TerminalStringFilter();
    let keys = '';
    for (let part; (part = stdin.read()) !== null;) keys += rendererFilter.feed(part.toString());
    expect(keys).toBe('ab');
  } finally {
    stdin.destroy();
    stdout.destroy();
  }
});
