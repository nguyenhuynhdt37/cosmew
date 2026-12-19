import {afterEach, describe, expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CONTRACT_VERSION, credentialRefSchema, type CredentialRef, type CredentialVault} from '@cosmew/contracts';
import {createSilentProbeWavBytes} from '@cosmew/models';
import {CosmewIpcHost, RemoteCosmewClient, type RemoteBackendMessage, type RemoteClientMessage} from '@cosmew/sdk';
import {Redactor} from '@cosmew/security';
import {startup} from '../bootstrap/startup';
import {startWebCompanionServer} from '../web-companion/server/main';
import {voiceVaultKey} from './voice-transcription';
import {buildSanitizedVoiceVocabularyHint} from './voice-vocabulary';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

class MemoryVault implements CredentialVault {
  readonly store = new Map<string, string>();
  async get(ref: CredentialRef): Promise<string | undefined> {
    return ref.kind === 'keyring' ? this.store.get(ref.key) : undefined;
  }
  async set(key: string, secret: string): Promise<void> {
    this.store.set(key, secret);
  }
  async delete(ref: CredentialRef): Promise<void> {
    if (ref.kind === 'keyring') this.store.delete(ref.key);
  }
}

function createInMemoryBridge() {
  const requests = new Set<(message: RemoteClientMessage) => void>();
  const replies = new Set<(message: RemoteBackendMessage) => void>();
  return {
    hostTransport: {
      send: (message: RemoteBackendMessage) => replies.forEach(listener => listener(message)),
      onMessage(listener: (message: RemoteClientMessage) => void) {
        requests.add(listener);
        return () => requests.delete(listener);
      },
    },
    clientTransport: {
      send: (message: RemoteClientMessage) => requests.forEach(listener => listener(message)),
      onMessage(listener: (message: RemoteBackendMessage) => void) {
        replies.add(listener);
        return () => replies.delete(listener);
      },
      onExit: () => () => {},
      close: () => replies.clear(),
    },
  };
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, {recursive: true, force: true});
  }
});

describe('Contract 1.119 — VoiceTranscriptionService, SecureVault, Remote IPC & Web Companion', () => {
  test('voiceVaultKey produces valid UUIDv4 credential references and buildSanitizedVoiceVocabularyHint redacts secrets', () => {
    expect(CONTRACT_VERSION).toBe('1.119');
    const key = voiceVaultKey('groq');
    expect(credentialRefSchema.safeParse({kind: 'keyring', key}).success).toBe(true);

    const repoDir = makeTempDir('cosmew-voice-repo-');
    mkdirSync(join(repoDir, '.git'), {recursive: true});
    writeFileSync(join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/feat/secret-tok12345\n', 'utf8');

    const redactor = new Redactor();
    redactor.register('tok12345');
    const hint = buildSanitizedVoiceVocabularyHint({workspaceRoot: repoDir, redactor});
    expect(hint).toContain('Terms: Cosmew, TypeScript');
    expect(hint).not.toContain('tok12345');
  });

  test('stores dedicated Voice API key in SecureVault (never settings.json) and streams WAV transcription over Remote IPC & Web Companion', async () => {
    const stateDir = makeTempDir('cosmew-voice-state-');
    const workspaceDir = makeTempDir('cosmew-voice-ws-');
    const vault = new MemoryVault();
    let capturedAuthHeader = '' as string | null;
    let capturedUrl = '';

    const app = startup(stateDir, {
      vault,
      offline: true,
      fetch: (async (input, init) => {
        capturedUrl = String(input);
        capturedAuthHeader = new Headers(init?.headers).get('authorization');
        return new Response(
          JSON.stringify({text: 'thêm chức năng voice hỗ trợ đa ngôn ngữ vào Cosmew', language: 'vi'}),
          {status: 200, headers: {'content-type': 'application/json'}},
        );
      }) as typeof fetch,
    });

    try {
      const localClient = app.createCosmewClient(workspaceDir);
      const bridge = createInMemoryBridge();
      const ipcHost = new CosmewIpcHost(localClient, bridge.hostTransport);
      const remoteClient = await RemoteCosmewClient.connect(bridge.clientTransport);

      const secret = 'gsk_live_voice_secret_99887766';
      const updated = await remoteClient.updateVoice({
        dedicated: {
          enabled: true,
          preset: 'groq',
          apiKey: secret,
        },
        pinned: {kind: 'dedicated'},
        preferences: {enabled: true, mode: 'hold', language: 'vi'},
      });

      expect(updated.dedicated?.hasVaultKey).toBe(true);
      expect(updated.dedicated?.keySource).toBe('vault');
      expect(updated.resolved?.candidate.providerId).toBe('groq');
      expect(JSON.stringify(updated)).not.toContain(secret);

      const settingsJsonText = readFileSync(join(stateDir, 'settings.json'), 'utf8');
      expect(settingsJsonText).not.toContain(secret);

      const testRes = await remoteClient.testVoice();
      expect(testRes.ok).toBe(true);
      expect(capturedUrl).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
      expect(capturedAuthHeader).toBe(`Bearer ${secret}`);

      const wavBytes = createSilentProbeWavBytes(240);
      const transcribed = await remoteClient.transcribeVoice({audio: wavBytes, mimeType: 'audio/wav'});
      expect(transcribed.text).toBe('thêm chức năng voice hỗ trợ đa ngôn ngữ vào Cosmew');
      expect(transcribed.language).toBe('vi');

      // Kiểm thử luôn Web Companion /api/voice/status và /api/voice/transcribe
      const web = startWebCompanionServer(app, {
        workspace: workspaceDir,
        port: 0,
      });
      try {
        const unauth = await fetch(`http://127.0.0.1:${web.port}/api/voice/status`);
        expect(unauth.status).toBe(401);

        const statusRes = await fetch(`http://127.0.0.1:${web.port}/api/voice/status`, {
          headers: {Authorization: `Bearer ${web.token}`},
        });
        expect(statusRes.status).toBe(200);
        const statusBody = await statusRes.text();
        expect(statusBody).not.toContain(secret);

        const badAudioRes = await fetch(`http://127.0.0.1:${web.port}/api/voice/transcribe`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${web.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            audioBase64: Buffer.from('not-a-wav-file-at-all-123456789012345678901234567890').toString('base64'),
          }),
        });
        expect(badAudioRes.status).toBe(400);

        const okAudioRes = await fetch(`http://127.0.0.1:${web.port}/api/voice/transcribe`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${web.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            audioBase64: Buffer.from(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength).toString('base64'),
            language: 'vi',
            vocabularyHint: `kiểm tra hàm handleLogin ${secret}`,
          }),
        });
        expect(okAudioRes.status).toBe(200);
        const okJson = (await okAudioRes.json()) as {text: string; provider: string};
        expect(okJson.text).toBe('thêm chức năng voice hỗ trợ đa ngôn ngữ vào Cosmew');
        expect(okJson.provider).toBe('groq');
      } finally {
        await web.close();
      }

      ipcHost.dispose();
    } finally {
      app.db.close();
    }
  });
});
