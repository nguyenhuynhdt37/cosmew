import {afterEach, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {ModelEvent, ModelPort, PlanState} from '@cosmew/contracts';
import {extractAutoMemories, looksLikeSensitiveMemory} from '@cosmew/core';
import {FileMemories} from '@cosmew/persistence';
import {Redactor, registerConfigSecrets, SessionGrants} from '@cosmew/security';
import {ToolDispatcher} from '@cosmew/tools';
import {WorkspaceRoot} from '@cosmew/workspace';
const secret = 'registered-secret-for-regression';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true});
});
function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fyn-redact-')));
  roots.push(root);
  const saved: PlanState[] = [];
  const tools = new ToolDispatcher({
    workspace: new WorkspaceRoot(root),
    grants: new SessionGrants(),
    approve: async () => 'deny',
    redact: t => t.replaceAll(secret, '[REDACTED]'),
    agentState: {updatePlan: p => saved.push(p)},
  });
  return {root, saved, call: (name: string, input: unknown) => tools.invoke({id: crypto.randomUUID(), name, input})};
}
test('notebook attachment names redact registered secrets before leaving the dispatcher', async () => {
  const s = setup();
  const path = secret + '.ipynb';
  writeFileSync(
    join(s.root, path),
    JSON.stringify({cells: [{cell_type: 'code', outputs: [{data: {'image/png': png}}]}]}),
  );
  const result = await s.call('read', {path});
  expect(result.status).toBe('ok');
  expect(result.attachments).toHaveLength(1);
  expect(JSON.stringify(result)).not.toContain(secret);
});
test('plan labels are redacted before the durable-state callback or UI sees them', async () => {
  const s = setup();
  const result = await s.call('update_plan', {
    explanation: secret,
    plan: [{step: secret, status: 'in_progress', activeForm: secret}],
  });
  expect(result.status).toBe('ok');
  expect(s.saved).toHaveLength(1);
  expect(JSON.stringify(s.saved)).not.toContain(secret);
  expect(s.saved[0]!.items[0]!.step).toBe('[REDACTED]');
});

test('UTF-8 Unicode registered secrets in media cannot leave as base64 attachments', async () => {
  const s = setup();
  const unicode = 'bí-mật-🔑-token';
  const tools = new ToolDispatcher({
    workspace: new WorkspaceRoot(s.root),
    grants: new SessionGrants(),
    approve: async () => 'deny',
    redact: t => t.replaceAll(unicode, '[REDACTED]'),
  });
  writeFileSync(join(s.root, 'unicode.pdf'), '%PDF-1.4\n' + unicode + '\n%%EOF');
  const result = await tools.invoke({id: crypto.randomUUID(), name: 'read', input: {path: 'unicode.pdf'}});
  expect(result.code).toBe('SECRET_IN_MEDIA');
  expect(result.attachments).toBeUndefined();
});

test('registerConfigSecrets catches compound secret names while ignoring benign suffixes, and stream redactor holds split Bearer/sk tokens', () => {
  const registered: string[] = [];
  registerConfigSecrets(
    {
      apiKey: 'val-apikey-1',
      pgPassword: 'val-pgpass-2',
      authToken: 'val-authtok-3',
      secretKey: 'val-secret-4',
      clientSecret: 'val-client-5',
      accessToken: 'val-access-6',
      auth_mode: 'benign-mode',
      token_type: 'benign-type',
      secret_timeout: 'benign-timeout',
      password_policy: 'benign-policy',
    },
    secret => registered.push(secret),
  );
  for (const expected of [
    'val-apikey-1',
    'val-pgpass-2',
    'val-authtok-3',
    'val-secret-4',
    'val-client-5',
    'val-access-6',
  ]) {
    expect(registered).toContain(expected);
  }
  for (const benign of ['benign-mode', 'benign-type', 'benign-timeout', 'benign-policy']) {
    expect(registered).not.toContain(benign);
  }
  const redactor = new Redactor();
  const stream = redactor.stream();
  const c1 = stream.push('Authorization: Bearer super_secret_');
  const c2 = stream.push('token_12345678901234567890\nkey=sk-proj-abcdef');
  const c3 = stream.push('1234567890abcdef1234567890 done');
  const tail = stream.finish();
  const combined = c1 + c2 + c3 + tail;
  expect(combined).not.toContain('super_secret_token_12345678901234567890');
  expect(combined).not.toContain('sk-proj-abcdef1234567890abcdef1234567890');
  expect(combined).toContain('done');
});

function streamRedacted(redactor: Redactor, chunks: readonly string[]) {
  const stream = redactor.stream();
  const body = chunks.map(chunk => stream.push(chunk)).join('');
  return body + stream.finish();
}

test.each(['Authorization: Bearer ', 'key=sk-'])(
  'stream redaction consumes a long synthetic credential after the first chunk ends (%s)',
  prefix => {
    const redactor = new Redactor();
    const chunks = [prefix + 'fixture'.repeat(60), 'continuation-fragment', '-final-fragment\r', '\nkeep this text'];
    const expected = redactor.text(chunks.join(''));
    const actual = streamRedacted(redactor, chunks);
    expect(actual.includes('continuation-fragment')).toBe(false);
    expect(actual).toBe(expected);
  },
);

test('stream redaction preserves the longest registered value across chunk boundaries', () => {
  const redactor = new Redactor();
  redactor.register('fixture-overlap');
  redactor.register('fixture-overlap-longer');
  const chunks = ['before \u{1F4C1} fixture-overlap', '-longer\r', '\nafter \u{1F4C4}'];
  expect(streamRedacted(redactor, chunks)).toBe(redactor.text(chunks.join('')));
});

test('stream redaction uses current registrations for pending prefixes', () => {
  const redactor = new Redactor();
  redactor.register('fixture-overlap');
  const stream = redactor.stream();
  expect(stream.push('before fixture-')).toBe('before ');
  redactor.register('fixture-overlap-longer');
  expect(stream.push('overlap-longer after') + stream.finish()).toBe('[REDACTED] after');
});

test('stream redaction preserves surrounding UTF-8 and CRLF across every byte boundary', () => {
  const redactor = new Redactor();
  redactor.register('dữ-liệu-🔑-giả');
  const source = 'trước\r\nxBearER fixture_token\r\n"Bearer " xsk-preserved sk-fixture\ndữ-liệu-🔑-giả\nsau 📄 sk-';
  const bytes = new TextEncoder().encode(source);
  const expected = redactor.text(source);
  for (let boundary = 1; boundary < bytes.length; boundary++) {
    const decoder = new TextDecoder();
    const first = decoder.decode(bytes.subarray(0, boundary), {stream: true});
    const second = decoder.decode(bytes.subarray(boundary));
    expect(streamRedacted(redactor, [first, second])).toBe(expected);
  }
});

test('Redactor.text and streamRedaction automatically redact high-precision provider/PEM/JWT secrets without false positives', () => {
  const redactor = new Redactor();
  const samples = {
    githubClassic: 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8',
    githubFine: 'github_pat_' + '11ABCDEFG0123456789_0123456789abcdef',
    gitlab: 'glpat-' + 'AbCdEf0123456789_-xy',
    slackBot: 'xoxb-1234567890-abcdef123456',
    slackUser: 'xoxp-9876543210-fedcba654321',
    npm: 'npm_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5',
    pypi: 'pypi-AgEI' + 'cHlwaS5vcmcCJDEyMzQ1Njc4OTA',
    google: 'AIza' + 'SyD_0123456789abcdefGHIJKLMNOPQRSTU',
    awsAkia: 'AKIAIOSFODNN7EXAMPLE',
    awsAsia: 'ASIA1234567890ABCDEF',
    jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.fixtureSignature012345',
    pemBlock:
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEfixtureBodyLine1\nMIIEfixtureBodyLine2\n-----END RSA PRIVATE KEY-----',
    pemHeaderOnly: '-----BEGIN EC PRIVATE KEY-----',
  };

  for (const [label, token] of Object.entries(samples)) {
    const input = `prefix ${token} suffix`;
    const expected = 'prefix [REDACTED] suffix';
    expect({label, text: redactor.text(input)}).toEqual({label, text: expected});
    // Single-character chunking exercises every prefix/boundary transition.
    const streamed = streamRedacted(redactor, [...input]);
    expect({label, streamed}).toEqual({label, streamed: expected});
  }

  // Ordinary prose, identifiers, public key headers, and malformed/over-long lookalikes stay intact.
  const benign = [
    'const script = "npm_install";',
    'short ghp_12345 and AIzaShort and glpat-short',
    'prefixAKIAIOSFODNN7EXAMPLE and AKIAIOSFODNN7EXAMPLEX',
    'my_ghp_' + 'a'.repeat(36),
    'eyJshort.eyJshort.sig1234567890',
    '-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A\n-----END PUBLIC KEY-----',
  ].join('\n');
  expect(redactor.text(benign)).toBe(benign);
  expect(streamRedacted(redactor, [...benign])).toBe(benign);
});

test('streamRedaction matches Redactor.text across every byte boundary for all new secret prefixes and long tokens', () => {
  const redactor = new Redactor();
  const source = [
    'gh=' + 'ghp_' + 'a'.repeat(36),
    'pat=' + 'github_pat_' + '1234567890_abcdefghijkl',
    'gl=' + 'glpat-' + '0123456789abcdefghij',
    'sl=' + 'xoxb-123456-abcdef1234',
    'np=' + 'npm_' + '0123456789abcdefghij0123456789',
    'py=' + 'pypi-AgEI' + '0123456789abcdefghij',
    'gg=' + 'AIza' + '0123456789abcdefghijklmnopqrstuvwxy',
    'aw1=AKIAIOSFODNN7EXAMPLE aw2=ASIA0123456789ABCDEF awNo=xAKIAIOSFODNN7EXAMPLE',
    'jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturePart12345',
    'pem=-----BEGIN OPENSSH PRIVATE KEY-----\nline1\nline2\n-----END OPENSSH PRIVATE KEY-----',
    'hdr=-----BEGIN PRIVATE KEY-----',
  ].join('\n');
  const expected = redactor.text(source);
  const bytes = new TextEncoder().encode(source);
  for (let boundary = 1; boundary < bytes.length; boundary++) {
    const decoder = new TextDecoder();
    const first = decoder.decode(bytes.subarray(0, boundary), {stream: true});
    const second = decoder.decode(bytes.subarray(boundary));
    expect(streamRedacted(redactor, [first, second])).toBe(expected);
  }

  // Long streaming tokens are swallowed in O(1) without leaking continuations.
  for (const prefix of ['ghp_' + 'a'.repeat(36), 'AIza' + 'b'.repeat(35), 'npm_' + 'c'.repeat(30)]) {
    const chunks = ['tok=' + prefix, 'continuation0123456789', 'tailPart\nkeep'];
    const actual = streamRedacted(redactor, chunks);
    expect(actual).toBe(redactor.text(chunks.join('')));
    expect(actual).toBe('tok=[REDACTED]\nkeep');
  }
});

test('memory extraction and FileMemories.write reject DB URLs, Basic auth, session cookies, provider tokens, and sensitive names', async () => {
  for (const sensitive of [
    'postgres://admin:supersecret@db.internal:5432/prod',
    'postgresql://user:p%40ss@localhost/app',
    'mysql://root:pass1234@127.0.0.1/app',
    'mongodb+srv://svc:secretpass@cluster0.example.net/app',
    'redis://default:redispass@cache.internal:6379',
    'rediss://svc:redispass@cache.internal:6380',
    'amqp://guest:rabbitpass@mq.internal/',
    'amqps://svc:rabbitpass@mq.internal/',
    'Authorization: Basic dXNlcjpzdXBlcnNlY3JldA==',
    'Basic dXNlcjpzdXBlcnNlY3JldA==',
    'Cookie: theme=dark; session_id=abcdef1234567890',
    'Set-Cookie: auth_token=tok9876543210; HttpOnly; Secure',
    'npm_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4O5',
    'whsec_0123456789abcdef0123456789abcdef',
    'SG.fixtureKeyPart01.fixtureSecretPart02',
    '-----BEGIN PRIVATE KEY-----',
    'AKIAIOSFODNN7EXAMPLE',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturePart12345',
  ]) {
    expect({sensitive, detected: looksLikeSensitiveMemory(sensitive)}).toEqual({sensitive, detected: true});
  }

  for (const benign of [
    'Connect to postgres://localhost:5432/dev using OS auth.',
    'Use basic troubleshooting steps when CI flakes.',
    'Cookie: theme=dark; lang=vi',
    'Always run bun test before committing.',
  ]) {
    expect({benign, detected: looksLikeSensitiveMemory(benign)}).toEqual({benign, detected: false});
  }

  // extractAutoMemories rejects secrets placed inside candidate.name (both registered and pattern-based).
  const redactor = new Redactor();
  redactor.register('secret-codename-token');
  const fakeModel: ModelPort = {
    async generate() {
      throw new Error('stream expected');
    },
    async *stream(): AsyncIterable<ModelEvent> {
      yield {
        type: 'textDelta',
        text: JSON.stringify({
          memories: [
            {
              name: 'secret-codename-token',
              type: 'project',
              description: 'Innocent description',
              content: 'Innocent body text.',
            },
            {
              name: 'glpat-0123456789abcdefghij',
              type: 'reference',
              description: 'Innocent description',
              content: 'Innocent body text.',
            },
            {
              name: 'safe-convention',
              type: 'feedback',
              description: 'Prefer strict types',
              content: 'Keep strict TypeScript enabled.',
            },
          ],
        }),
      };
      yield {type: 'completed', finishReason: 'stop', usage: {inputTokens: 10, outputTokens: 5, costUSD: null}};
    },
  };
  const extracted = await extractAutoMemories({
    model: fakeModel,
    selection: {accountId: crypto.randomUUID(), modelId: 'small-model'},
    messages: [
      {role: 'user', content: 'Keep strict TypeScript enabled.'},
      {role: 'assistant', content: 'Understood.'},
    ],
    existing: [],
    redact: text => redactor.text(text),
  });
  expect(extracted.candidates.map(c => c.name)).toEqual(['safe-convention']);
  expect(extracted.rejectedSensitive).toBe(2);

  // FileMemories.write blocks secrets directly even when caller supplies a no-op redactor.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cosmew-mem-sec-')));
  roots.push(root);
  const state = join(root, 'state');
  const workspace = join(root, 'ws');
  mkdirSync(state);
  mkdirSync(workspace);
  const memories = new FileMemories(state, workspace, text => text);
  const base = {name: 'safe-note', description: 'Safe note', type: 'project' as const, content: 'Safe content.'};

  for (const entry of [
    {...base, content: 'DB is postgres://admin:supersecret@db.internal:5432/prod'},
    {...base, content: 'Use Basic dXNlcjpzdXBlcnNlY3JldA=='},
    {...base, content: 'Cookie: session_id=abcdef1234567890'},
    {...base, content: '-----BEGIN RSA PRIVATE KEY-----\nMIIE...\n-----END RSA PRIVATE KEY-----'},
    {...base, content: 'AWS key AKIAIOSFODNN7EXAMPLE'},
    {...base, content: 'GitHub token ghp_' + 'a'.repeat(36)},
    {...base, content: 'JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturePart12345'},
    {...base, description: 'Webhook whsec_0123456789abcdef0123456789'},
    {...base, name: 'glpat-0123456789abcdefghij'},
  ]) {
    expect(() => memories.write(entry)).toThrow();
  }
  expect(memories.list()).toEqual([]);

  // Safe entries still persist cleanly.
  memories.write(base);
  expect(memories.list().map(m => m.name)).toEqual(['safe-note']);
});
