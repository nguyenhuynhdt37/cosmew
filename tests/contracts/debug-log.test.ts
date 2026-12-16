import {describe, expect, test} from 'bun:test';
import {mkdtempSync, readFileSync, rmSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDebugLog} from '../../apps/cli/src/bootstrap/debug-log';

describe('COSMEW_DEBUG_LOG', () => {
  test('is off when unset or when the path is relative', () => {
    expect(createDebugLog({}, t => t)).toBeUndefined();
    expect(createDebugLog({COSMEW_DEBUG_LOG: 'relative.log'}, t => t)).toBeUndefined();
  });

  test('writes redacted JSONL with owner-only permissions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'debug-log-'));
    try {
      const file = join(dir, 'trace.log');
      const log = createDebugLog({COSMEW_DEBUG_LOG: file}, t => t.replaceAll('sk-secret', '[REDACTED]'));
      log!.write('tool', {tool: 'exec_command', target: 'curl -H sk-secret'});
      log!.write('tool', {tool: 'read', target: 'a.ts'});
      const lines = readFileSync(file, 'utf8').trim().split('\n');
      expect(lines).toHaveLength(2);
      expect(lines[0]).not.toContain('sk-secret');
      expect(JSON.parse(lines[0]!)).toMatchObject({kind: 'tool', tool: 'exec_command', target: 'curl -H [REDACTED]'});
      if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, {recursive: true, force: true});
    }
  });

  test('a write failure is swallowed and stops further attempts', () => {
    const log = createDebugLog({COSMEW_DEBUG_LOG: '/nonexistent-dir-xyz/trace.log'}, t => t);
    expect(() => log!.write('tool', {})).not.toThrow();
    expect(() => log!.write('tool', {})).not.toThrow();
  });
});
