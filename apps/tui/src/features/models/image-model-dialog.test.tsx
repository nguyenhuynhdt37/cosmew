/** @jsxImportSource @opentui/solid */
import {afterEach, expect, test} from 'bun:test';
import {onMount, Show} from 'solid-js';
import type {ImageModelCandidate, ImageModelStatus, Selection, ToolCall} from '@cosmew/contracts';
import {useOverlay} from '../../contexts/overlay';
import {createClientFixture} from '../../testing/client-fixture';
import {renderSolid} from '../../testing/render-solid';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {toolDisplay} from '../transcript/tool-display';
import {ImageModelDialog} from './views/image-model-dialog';

const mounted = new Set<() => Promise<void>>();
afterEach(async () => {
  for (const close of [...mounted]) await close();
});

const GEMINI_ID = '11111111-1111-4111-8111-111111111111';
const OPENAI_ID = '22222222-2222-4222-8222-222222222222';
const GATEWAY_ID = '33333333-3333-4333-8333-333333333333';

function sampleCandidates(): ImageModelCandidate[] {
  return [
    {
      accountId: GEMINI_ID,
      accountAlias: 'gemini',
      accountStatus: 'valid',
      providerId: 'google-gemini',
      providerName: 'Google Gemini',
      modelId: 'gemini-2.5-flash-image',
      modelName: 'Gemini 2.5 Flash Image',
      wire: 'gemini-native',
      tier: 1,
      score: 140,
      activeAccount: true,
      pinned: false,
      configuredDefault: false,
      catalogVerified: true,
    },
    {
      accountId: OPENAI_ID,
      accountAlias: 'openai',
      accountStatus: 'valid',
      providerId: 'openai',
      providerName: 'OpenAI',
      modelId: 'gpt-image-1',
      modelName: 'GPT Image 1',
      wire: 'openai-images',
      tier: 2,
      score: 110,
      activeAccount: false,
      pinned: false,
      configuredDefault: false,
      catalogVerified: true,
    },
    {
      accountId: GATEWAY_ID,
      accountAlias: 'agy-ultra',
      accountStatus: 'valid',
      providerId: 'gateway',
      providerName: 'Antigravity Gateway',
      modelId: 'imagen-4-ultra',
      modelName: 'Imagen 4 Ultra',
      wire: 'chat-modalities',
      tier: 3,
      score: 90,
      activeAccount: false,
      pinned: false,
      configuredDefault: false,
      catalogVerified: false,
    },
  ];
}

function makeImageFixture(initial: {candidates?: ImageModelCandidate[]; pinned?: Selection | null} = {}) {
  const candidates = initial.candidates ?? sampleCandidates();
  let pinned: Selection | null = initial.pinned ?? null;
  const calls: Array<Selection | null> = [];

  const computeStatus = (): ImageModelStatus => {
    const pinnedMatch = pinned
      ? candidates.find(c => c.accountId === pinned!.accountId && c.modelId === pinned!.modelId)
      : undefined;
    const resolved = pinnedMatch
      ? {candidate: {...pinnedMatch, pinned: true}, source: 'pinned' as const}
      : candidates[0]
        ? {
            candidate: candidates[0],
            source: candidates[0].activeAccount ? ('active-account' as const) : ('priority-ranked' as const),
          }
        : null;
    return {
      pinned,
      configuredModel: null,
      fallbackEnabled: true,
      resolved,
      candidates: candidates.map(c => ({
        ...c,
        pinned: Boolean(pinned && pinned.accountId === c.accountId && pinned.modelId === c.modelId),
      })),
    };
  };

  const fixture = createClientFixture({
    imageModelStatus: computeStatus,
    selectImageModel: next => {
      calls.push(next);
      pinned = next;
      return computeStatus();
    },
  });

  return {...fixture, calls};
}

async function mountDialog(
  fixture: ReturnType<typeof makeImageFixture>,
  props: {onChanged?: () => void; width?: number; rows?: number; initialQuery?: string} = {},
) {
  const width = props.width ?? 116;
  const rows = props.rows ?? 32;
  let overlayRef!: ReturnType<typeof useOverlay>;

  function Host() {
    const overlay = useOverlay();
    overlayRef = overlay;
    onMount(() => {
      overlay.open(
        'image-models',
        () => (
          <LiveDialog rows={rows} fullScreen>
            <ImageModelDialog width={width} initialQuery={props.initialQuery} onChanged={props.onChanged} />
          </LiveDialog>
        ),
        {fullScreen: true},
      );
    });
    return (
      <Show when={overlay.active} keyed>
        {entry => (typeof entry.content === 'function' ? entry.content() : entry.content)}
      </Show>
    );
  }

  const view = await renderSolid(() => <Host />, {client: fixture.client, width, rows});
  const unmount = async () => {
    mounted.delete(unmount);
    await view.unmount();
  };
  mounted.add(unmount);
  return {
    ...view,
    unmount,
    isClosed: () => !overlayRef.active,
    async pressAndSettle(seq: string) {
      await view.press(seq);
      await Bun.sleep(5);
      await view.flush();
    },
  };
}

test('renders Auto priority and prioritized #1/#2/#3 candidates across gemini, openai and agy-ultra', async () => {
  const fixture = makeImageFixture();
  const view = await mountDialog(fixture);
  const frame = view.frame();

  expect(view.isClosed()).toBe(false);
  expect(frame).toContain('Image generation model');
  expect(frame).toContain('gemini · gemini-2.5-flash-image');
  expect(frame).toContain('Auto priority (4-tier)');
  expect(frame).toContain('#1 gemini-2.5-flash-image');
  expect(frame).toContain('#2 gpt-image-1');
  expect(frame).toContain('#3 imagen-4-ultra');
  expect(frame).toContain('gemini');
  expect(frame).toContain('openai');
  expect(frame).toContain('agy-ultra');
  expect(frame.indexOf('Auto priority (4-tier)')).toBeLessThan(frame.indexOf('#1 gemini-2.5-flash-image'));
  expect(frame.indexOf('#1 gemini-2.5-flash-image')).toBeLessThan(frame.indexOf('#2 gpt-image-1'));
  expect(frame.indexOf('#2 gpt-image-1')).toBeLessThan(frame.indexOf('#3 imagen-4-ultra'));
});

test('selecting candidate #2 pins {accountId, modelId}, notifies onChanged, and closes dialog', async () => {
  const fixture = makeImageFixture();
  let changed = 0;
  const view = await mountDialog(fixture, {onChanged: () => changed++});

  await view.pressAndSettle('\x1b[B');
  await view.pressAndSettle('\x1b[B');
  await view.pressAndSettle('\r');

  expect(fixture.calls).toEqual([{accountId: OPENAI_ID, modelId: 'gpt-image-1'}]);
  expect(changed).toBe(1);
  expect(view.isClosed()).toBe(true);
});

test('when a model is pinned, selecting Auto priority clears the pin with selectImageModel(null)', async () => {
  const fixture = makeImageFixture({pinned: {accountId: OPENAI_ID, modelId: 'gpt-image-1'}});
  const view = await mountDialog(fixture);

  expect(view.isClosed()).toBe(false);
  expect(view.frame()).toContain('Pinned');
  await view.pressAndSettle('\x1b[A');
  await view.pressAndSettle('\x1b[A');
  await view.pressAndSettle('\r');

  expect(fixture.calls).toEqual([null]);
  expect(view.isClosed()).toBe(true);
});

test('empty candidate list shows clear /connect guidance', async () => {
  const fixture = makeImageFixture({candidates: []});
  const view = await mountDialog(fixture);
  const frame = view.frame();

  expect(frame).toContain('Image generation model');
  expect(frame).toContain('No image-capable account signed in');
  expect(frame).toContain('/connect');
  expect(frame).toContain('Google Gemini');
  expect(frame).not.toContain('Auto priority (4-tier)');
});

test('Vietnamese UI translates title, Auto priority label, and tier labels', async () => {
  const fixture = makeImageFixture({pinned: {accountId: OPENAI_ID, modelId: 'gpt-image-1'}});
  fixture.client.updateUserPreferences({uiLanguage: 'vi'});
  const view = await mountDialog(fixture);
  const frame = view.frame();

  expect(frame).toContain('Mô hình tạo ảnh');
  expect(frame).toContain('Tự động theo ưu tiên (4 tầng)');
  expect(frame).toContain('Đã ghim');
  expect(frame).toContain('TẦNG 1 — GEMINI / IMAGEN');
});

test('toolDisplay formats generate_image concisely in English and Vietnamese without mutating call name', () => {
  const imgCall: ToolCall = {id: 'img-1', name: 'generate_image', input: {path: 'public/hero.png', prompt: 'neon'}};
  expect(toolDisplay(imgCall, undefined, false, false, '', 'en').title).toBe('Generate Image(public/hero.png)');
  expect(toolDisplay(imgCall, undefined, false, false, '', 'vi').title).toBe('Tạo ảnh(public/hero.png)');
  expect(imgCall.name).toBe('generate_image');
});
