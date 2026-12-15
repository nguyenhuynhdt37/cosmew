import {expect, test} from 'bun:test';
import {CosmewError} from '@cosmew/contracts';
import {RemoteBackendError} from '@cosmew/sdk';
import {startupFailureLines} from './shared/startup-error';

test('STORAGE identifies the configured state directory and gives concrete recovery steps', () => {
  const lines = startupFailureLines(new CosmewError('STORAGE'), '/tmp/cosmew-state');
  expect(lines[0]).toContain('/tmp/cosmew-state');
  expect(lines[1]).toMatch(/permissions.*close other Cosmew processes.*update Cosmew/i);
  expect(lines[2]).toBe('Error code STORAGE');
});

test('STORAGE includes the known schema versions when choosing recovery guidance', () => {
  const error = new CosmewError('STORAGE');
  error.message = 'Database user_version 16 exceeds the supported maximum of 15.';
  const lines = startupFailureLines(error);
  expect(lines[0]).toMatch(/~\/\.cosmew.*user_version 16.*maximum of 15/);
  expect(lines[1]).toMatch(/update Cosmew/i);
  expect(lines[2]).toBe('Error code STORAGE');
});

test('STORAGE shows stored settings validation failures in the human diagnostic', () => {
  const error = new CosmewError('STORAGE');
  error.message = 'Stored settings could not be validated at $.accounts[0].futureSetting.';
  const lines = startupFailureLines(error, '/tmp/cosmew-state');
  expect(lines[0]).toContain(error.message);
  expect(lines[2]).toBe('Error code STORAGE');
});

test('the fatal CLI reporter drains its diagnostic and exits even with an active handle', async () => {
  const child = Bun.spawn(
    [
      process.execPath,
      '--config=/dev/null',
      '-e',
      `import {reportCliFailure} from './apps/cli/src/shared/startup-error';
       import {CosmewError} from '@cosmew/contracts';
       setInterval(() => {}, 1000);
       await reportCliFailure(new CosmewError('CANCELLED'));`,
    ],
    {stdin: 'ignore', stdout: 'ignore', stderr: 'pipe', timeout: 1_000, killSignal: 'SIGKILL'},
  );
  const [status, diagnostic] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(JSON.parse(diagnostic)).toMatchObject({code: 'CANCELLED'});
  expect(status).toBe(130);
});

test('AUTH suggests the Cosmew sign-in command', () => {
  const lines = startupFailureLines(new CosmewError('AUTH'));
  expect(lines[0]).toMatch(/credentials/i);
  expect(lines[1]).toContain('cosmew login');
  expect(lines[2]).toBe('Error code AUTH');
});

test('TRANSPORT explains a failed backend connection without rendering its stderr', () => {
  const error = new RemoteBackendError('BACKEND_EXITED', '{"unexpected":"private stderr"}');
  const lines = startupFailureLines(error);
  expect(lines[0]).toMatch(/backend/i);
  expect(lines[1]).toContain('cosmew');
  expect(lines[2]).toBe('Error code TRANSPORT');
  expect(lines.join('\n')).not.toContain('private stderr');
});
