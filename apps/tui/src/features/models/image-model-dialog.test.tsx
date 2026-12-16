/** @jsxImportSource @opentui/solid */
import {afterEach, describe, expect, test} from 'bun:test';
import {onMount, Show} from 'solid-js';
import type {ImageModelCandidate, ImageModelStatus, Selection, ToolCall} from '@cosmew/contracts';
import {useOverlay} from '../../contexts/overlay';
import {createClientFixture} from '../../testing/client-fixture';
import {renderSolid} from '../../testing/render-solid';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {toolDisplay} from '../transcript/tool-display';
import {
  accountStatusLabel,
  buildAutoOption,
  buildCandidateOption,
  buildImageModelOptions,
  candidateFooter,
  imageModelSubtitle,
  imageSourceLabel,
  isSameSelection,
  tierCategory,
} from './image-model-logic';
import {ImageModelDialog} from './main';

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

function makeImageFixture(
  initial: {
    candidates?: ImageModelCandidate[];
    pinned?: Selection | null;
    onSelectError?: Error;
  } = {},
) {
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
      if (initial.onSelectError) throw initial.onSelectError;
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
  expect(frame).toContain('Lọc theo mô hình, tài khoản, nhà cung cấp hoặc tầng…');
});

test('filters by Vietnamese accented queries (tầng 2, tự động) and shows noMatchText in EN and VI', async () => {
  const tierFixture = makeImageFixture();
  const tierView = await mountDialog(tierFixture, {initialQuery: 'tầng 2'});
  const tierFrame = tierView.frame();
  expect(tierFrame).toContain('#2 gpt-image-1');
  expect(tierFrame).not.toContain('#3 imagen-4-ultra');
  expect(tierFrame).not.toContain('Auto priority (4-tier)');

  const autoFixture = makeImageFixture();
  const autoView = await mountDialog(autoFixture, {initialQuery: 'tự động'});
  const autoFrame = autoView.frame();
  expect(autoFrame).toContain('Auto priority (4-tier)');
  expect(autoFrame).not.toContain('#2 gpt-image-1');

  const noMatchEn = await mountDialog(makeImageFixture(), {initialQuery: 'nonexistent-model-xyz'});
  expect(noMatchEn.frame()).toContain('No matching image models');

  const viFixture = makeImageFixture();
  viFixture.client.updateUserPreferences({uiLanguage: 'vi'});
  const noMatchVi = await mountDialog(viFixture, {initialQuery: 'khong-ton-tai-xyz'});
  expect(noMatchVi.frame()).toContain('Không tìm thấy mô hình tạo ảnh phù hợp');
});

test('when selectImageModel throws, shows error notice, skips onChanged, and keeps dialog open', async () => {
  const fixture = makeImageFixture({onSelectError: new Error('Disk full while saving pin')});
  let changed = 0;
  const view = await mountDialog(fixture, {onChanged: () => changed++});

  await view.pressAndSettle('\x1b[B');
  await view.pressAndSettle('\r');

  expect(fixture.calls).toEqual([{accountId: GEMINI_ID, modelId: 'gemini-2.5-flash-image'}]);
  expect(changed).toBe(0);
  expect(view.isClosed()).toBe(false);
  expect(view.frame()).toContain('Action failed; review current state and retry.');
});

test('stale pin with empty candidates still renders Auto priority so the user can unpin', async () => {
  const fixture = makeImageFixture({
    candidates: [],
    pinned: {accountId: OPENAI_ID, modelId: 'gpt-image-1'},
  });
  let changed = 0;
  const view = await mountDialog(fixture, {onChanged: () => changed++});
  const frame = view.frame();

  expect(view.isClosed()).toBe(false);
  expect(frame).toContain('Auto priority (4-tier)');
  expect(frame).toContain('Pinned: gpt-image-1 (unavailable)');
  await view.pressAndSettle('\r');

  expect(fixture.calls).toEqual([null]);
  expect(changed).toBe(1);
  expect(view.isClosed()).toBe(true);
});

test('distinguishes resolved Active badge from sibling Active acct on the same active account (EN and VI)', async () => {
  const siblingCandidates: ImageModelCandidate[] = [
    sampleCandidates()[0]!,
    {
      ...sampleCandidates()[0]!,
      modelId: 'imagen-3.0-generate-002',
      modelName: 'Imagen 3.0 Generate',
      score: 130,
      activeAccount: true,
    },
  ];
  const enFixture = makeImageFixture({candidates: siblingCandidates});
  const enView = await mountDialog(enFixture);
  const enFrame = enView.frame();
  expect(enFrame).toContain('#1 gemini-2.5-flash-image');
  expect(enFrame).toContain('#2 imagen-3.0-generate-002');
  expect(enFrame).toContain('Active');
  expect(enFrame).toContain('Active acct');

  const viFixture = makeImageFixture({candidates: siblingCandidates});
  viFixture.client.updateUserPreferences({uiLanguage: 'vi'});
  const viView = await mountDialog(viFixture);
  const viFrame = viView.frame();
  expect(viFrame).toContain('Đang dùng');
  expect(viFrame).toContain('TK đang dùng');
});

describe('image-model-logic pure helpers', () => {
  const en = (e: string, _v: string) => e;
  const vi = (_e: string, v: string) => v;

  test('translates tiers, sources, account statuses, and selection equality cleanly', () => {
    const first = sampleCandidates()[0]!;
    expect(isSameSelection({accountId: GEMINI_ID, modelId: 'gemini-2.5-flash-image'}, first)).toBe(true);
    expect(isSameSelection({accountId: OPENAI_ID, modelId: 'gemini-2.5-flash-image'}, first)).toBe(false);
    expect(isSameSelection(null, first)).toBe(false);

    expect(tierCategory(1, en)).toBe('Tier 1 — Gemini / Imagen');
    expect(tierCategory(2, vi)).toBe('Tầng 2 — OpenAI');
    expect(tierCategory(3, en)).toBe('Tier 3 — OpenRouter / Gateway');
    expect(tierCategory(4, vi)).toBe('Tầng 4 — xAI');

    expect(imageSourceLabel('explicit', vi)).toBe('chỉ định');
    expect(imageSourceLabel('pinned', vi)).toBe('đã ghim');
    expect(imageSourceLabel('config', vi)).toBe('cấu hình');
    expect(imageSourceLabel('active-account', vi)).toBe('tài khoản đang dùng');
    expect(imageSourceLabel('priority-ranked', vi)).toBe('xếp hạng ưu tiên');
    expect(imageSourceLabel('priority-ranked', en)).toBe('priority-ranked');

    expect(accountStatusLabel('valid', vi)).toBe('Hợp lệ');
    expect(accountStatusLabel('unvalidated', vi)).toBe('Chưa xác minh');
    expect(accountStatusLabel('invalid', vi)).toBe('Không hợp lệ');
    expect(accountStatusLabel('logged-out', vi)).toBe('Đã đăng xuất');
  });

  test('candidateFooter distinguishes pinned, resolved, activeAccount sibling, and account statuses', () => {
    const base = sampleCandidates()[0]!;
    expect(candidateFooter(base, true, true, en)).toEqual({label: 'Pinned', tone: 'success'});
    expect(candidateFooter(base, false, true, en)).toEqual({label: 'Active', tone: 'accent'});
    expect(candidateFooter(base, false, false, en)).toEqual({label: 'Active acct', tone: 'path'});
    expect(candidateFooter(base, false, false, vi)).toEqual({label: 'TK đang dùng', tone: 'path'});
    expect(candidateFooter({...base, activeAccount: false, accountStatus: 'valid'}, false, false, en)).toEqual({
      label: 'Valid',
      tone: 'dim',
    });
    expect(candidateFooter({...base, activeAccount: false, accountStatus: 'unvalidated'}, false, false, en)).toEqual({
      label: 'Unverified',
      tone: 'warning',
    });
    expect(candidateFooter({...base, activeAccount: false, accountStatus: 'invalid'}, false, false, en)).toEqual({
      label: 'Invalid',
      tone: 'error',
    });
  });

  test('buildImageModelOptions, buildAutoOption, buildCandidateOption, and imageModelSubtitle handle stale pins and VI search keywords', () => {
    const emptyUnpinned: ImageModelStatus = {
      pinned: null,
      configuredModel: null,
      fallbackEnabled: true,
      resolved: null,
      candidates: [],
    };
    expect(buildImageModelOptions(emptyUnpinned, en)).toEqual([]);
    expect(imageModelSubtitle(emptyUnpinned, vi)).toBe('Chưa đăng nhập tài khoản hỗ trợ tạo ảnh');

    const stalePinned: ImageModelStatus = {
      pinned: {accountId: OPENAI_ID, modelId: 'gpt-image-1'},
      configuredModel: null,
      fallbackEnabled: false,
      resolved: null,
      candidates: [],
    };
    const staleOptions = buildImageModelOptions(stalePinned, vi);
    expect(staleOptions).toHaveLength(1);
    expect(staleOptions[0]!.id).toBe('auto');
    expect(staleOptions[0]!.searchText).toContain('tự động ưu tiên');
    expect(Array.isArray(staleOptions[0]!.detail) && staleOptions[0]!.detail.join(' ')).toContain('bỏ ghim');
    expect(imageModelSubtitle(stalePinned, vi)).toBe('Đã ghim: gpt-image-1 (không khả dụng)');

    const cand = sampleCandidates()[1]!;
    const status: ImageModelStatus = {
      pinned: null,
      configuredModel: null,
      fallbackEnabled: true,
      resolved: {candidate: cand, source: 'priority-ranked'},
      candidates: [cand],
    };
    const autoOpt = buildAutoOption(status, en);
    expect(autoOpt.searchText).toContain('automatic');
    const candOpt = buildCandidateOption(cand, 0, status, en);
    expect(candOpt.searchText).toContain('tier 2');
    expect(candOpt.searchText).toContain('tầng 2');
    expect(candOpt.searchText).toContain('tang 2');
  });
});

test('toolDisplay formats generate_image concisely in English and Vietnamese without mutating call name', () => {
  const imgCall: ToolCall = {id: 'img-1', name: 'generate_image', input: {path: 'public/hero.png', prompt: 'neon'}};
  expect(toolDisplay(imgCall, undefined, false, false, '', 'en').title).toBe('Generate Image(public/hero.png)');
  expect(toolDisplay(imgCall, undefined, false, false, '', 'vi').title).toBe('Tạo ảnh(public/hero.png)');
  expect(imgCall.name).toBe('generate_image');
});
