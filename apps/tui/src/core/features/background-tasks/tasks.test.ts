import {describe, expect, test} from 'bun:test';
import {
  detectServerEndpoint,
  formatTaskBreakdown,
  sortTasksBySection,
  taskBreakdown,
  taskCategory,
  taskShellLabel,
  type VisibleTask,
} from './tasks';

function task(extra: Partial<VisibleTask>): VisibleTask {
  return {id: 't', kind: 'shell', description: 'ls', status: 'running', startedAt: '', outputTail: '', ...extra};
}

describe('detectServerEndpoint', () => {
  test('reads the last local URL and normalizes loopback aliases', () => {
    expect(detectServerEndpoint('  ➜  Local:   http://localhost:5173/\n  ➜  Network: use --host')).toEqual({
      port: 5173,
      url: 'http://localhost:5173',
    });
    expect(detectServerEndpoint('Server on http://0.0.0.0:3000\nmoved to http://127.0.0.1:3001/app')?.url).toBe(
      'http://localhost:3001/app',
    );
  });

  test('falls back to a listening port message and ignores unrelated numbers', () => {
    expect(detectServerEndpoint('Server listening on port 8080')?.port).toBe(8080);
    expect(detectServerEndpoint('compiled 1200 modules in 3000 ms')).toBeUndefined();
    expect(detectServerEndpoint('http://localhost:99999')).toBeUndefined();
    expect(detectServerEndpoint('')).toBeUndefined();
  });
});

describe('task categories', () => {
  test('agents, plain shells and dev servers are told apart; finished shells are plain shells', () => {
    expect(taskCategory(task({kind: 'agent', description: 'review'}))).toBe('agent');
    expect(taskCategory(task({description: 'bun test'}))).toBe('shell');
    expect(taskCategory(task({description: 'npm run dev'}))).toBe('server');
    expect(taskCategory(task({description: 'node app.js', outputTail: 'ready at http://localhost:4000'}))).toBe(
      'server',
    );
    expect(taskCategory(task({description: 'npm run dev', status: 'done'}))).toBe('shell');
  });

  test('sections keep agents first and breakdown counts every kind', () => {
    const list = [
      task({id: 'a', description: 'npm run dev'}),
      task({id: 'b', kind: 'agent'}),
      task({id: 'c', description: 'make'}),
    ];
    expect(sortTasksBySection(list).map(t => t.id)).toEqual(['b', 'a', 'c']);
    const breakdown = taskBreakdown(list);
    expect(breakdown).toEqual({agents: 1, shells: 1, servers: 1, total: 3});
    expect(formatTaskBreakdown(breakdown)).toBe('1 agent · 1 shell · 1 dev server');
    expect(formatTaskBreakdown({agents: 0, shells: 2, servers: 0})).toBe('2 shells');
  });

  test('pinned shell label never contains the command and adds the port of a dev server', () => {
    const secret = task({description: 'curl -H "Authorization: Bearer SECRET" example.com'});
    expect(taskShellLabel(secret, 2)).toBe('Shell task 2');
    expect(taskShellLabel(task({description: 'npm run dev', outputTail: 'http://localhost:5173'}), 1)).toBe(
      'Dev server 1 · :5173',
    );
    expect(taskShellLabel(task({description: 'npm run dev'}), 4)).toBe('Dev server 4');
  });
});
