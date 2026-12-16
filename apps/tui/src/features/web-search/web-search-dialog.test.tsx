/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {Show, onMount} from 'solid-js';
import {
  WEB_SEARCH_PROVIDER_CATALOG,
  type WebSearchConfigPatch,
  type WebSearchProviderId,
  type WebSearchProviderPreference,
  type WebSearchStatus,
  type WebSearchTestResult,
} from '@cosmew/contracts';
import {parseSlashCommand} from '@cosmew/sdk';
import {useOverlay} from '../../contexts/overlay';
import {UiLanguageProvider} from '../../contexts/ui-language';
import {routeCommand} from '../../shell/commands/main';
import {createClientFixture} from '../../testing/client-fixture';
import {renderSolid} from '../../testing/render-solid';
import {settle} from '../../testing/wait';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {WebSearchDialog} from './main';

const DOWN = '\x1b[B';
const ENTER = '\r';
const CTRL_T = '\x14';
const CTRL_X = '\x18';

function createStatefulWebSearchFixture(initial?: {
  preference?: WebSearchProviderPreference;
  vaultKeys?: Partial<Record<WebSearchProviderId, string>>;
  envKeys?: Partial<Record<WebSearchProviderId, string>>;
  testOutcome?: (provider: WebSearchProviderId) => WebSearchTestResult;
}) {
  let preference: WebSearchProviderPreference = initial?.preference ?? 'auto';
  const vault = new Map<WebSearchProviderId, string>(
    Object.entries(initial?.vaultKeys ?? {}) as [WebSearchProviderId, string][],
  );
  const env = new Map<WebSearchProviderId, string>(
    Object.entries(initial?.envKeys ?? {}) as [WebSearchProviderId, string][],
  );
  const updates: WebSearchConfigPatch[] = [];
  const tested: WebSearchProviderId[] = [];

  const computeStatus = (): WebSearchStatus => {
    const activeProvider: WebSearchProviderId =
      preference !== 'auto'
        ? preference
        : (WEB_SEARCH_PROVIDER_CATALOG.find(m => vault.has(m.id) || env.has(m.id))?.id ?? 'exa');
    const sourceOf = (id: WebSearchProviderId) => (vault.has(id) ? 'vault' : env.has(id) ? 'env' : 'none');
    const activeMeta = WEB_SEARCH_PROVIDER_CATALOG.find(m => m.id === activeProvider)!;
    return {
      preference,
      activeProvider,
      activeEndpoint: activeMeta.endpoint,
      activeKeySource: sourceOf(activeProvider),
      lastStatus: 'disabled',
      providers: WEB_SEARCH_PROVIDER_CATALOG.map(meta => ({
        ...meta,
        keySource: sourceOf(meta.id),
        hasVaultKey: vault.has(meta.id),
        hasEnvKey: env.has(meta.id),
        active: meta.id === activeProvider,
      })),
    };
  };

  const fixture = createClientFixture({
    webSearchStatus: computeStatus,
    updateWebSearch: async patch => {
      updates.push(patch);
      if (patch.preference) preference = patch.preference;
      if (patch.setKey) vault.set(patch.setKey.provider, patch.setKey.apiKey);
      if (patch.clearKey) vault.delete(patch.clearKey);
      return computeStatus();
    },
    testWebSearch: async provider => {
      const target = provider ?? computeStatus().activeProvider;
      tested.push(target);
      return (
        initial?.testOutcome?.(target) ?? {
          ok: true,
          provider: target,
          endpoint: WEB_SEARCH_PROVIDER_CATALOG.find(m => m.id === target)!.endpoint,
          keySource: vault.has(target) ? 'vault' : env.has(target) ? 'env' : 'none',
          latencyMs: 42,
          resultCount: 1,
          message: `${target} connected (42ms, 1 result).`,
        }
      );
    },
  });

  return {...fixture, updates, tested, vault};
}

async function mountWebSearchDialog(
  fixture: ReturnType<typeof createStatefulWebSearchFixture>,
  options: {language?: 'en' | 'vi'; onChanged?: () => void; width?: number; rows?: number} = {},
) {
  const width = options.width ?? 108;
  const rows = options.rows ?? 32;

  function Host() {
    const overlay = useOverlay();
    onMount(() => {
      overlay.open(
        'web-search',
        () => (
          <LiveDialog rows={rows} fullScreen>
            <WebSearchDialog width={width} onChanged={options.onChanged} />
          </LiveDialog>
        ),
        {fullScreen: true},
      );
    });
    return (
      <UiLanguageProvider initialLanguage={options.language ?? 'en'}>
        <Show when={overlay.active} keyed>
          {entry => (typeof entry.content === 'function' ? entry.content() : entry.content)}
        </Show>
      </UiLanguageProvider>
    );
  }

  return renderSolid(() => <Host />, {client: fixture.client, width, rows});
}

describe('WebSearchDialog & /search command', () => {
  test('/search and /web-search parse in SLASH_COMMANDS and route status/auto/test/open actions', async () => {
    expect(parseSlashCommand('/search').definition?.command).toBe('/search');
    expect(parseSlashCommand('/web-search').definition?.command).toBe('/search');

    const {client, updates, tested} = createStatefulWebSearchFixture({
      preference: 'tavily',
      vaultKeys: {tavily: 'tvly-secret'},
    });
    client.updateUserPreferences({uiLanguage: 'vi'});
    const notices: string[] = [];
    const opened: string[] = [];
    const host = {
      client,
      busy: () => false,
      open: (route: string, arg?: string) => opened.push(arg ? `${route}:${arg}` : route),
      notice: (text: string) => notices.push(text),
      exit: () => {},
      reset: () => {},
      submit: () => true,
      uiLanguage: 'vi' as const,
    };

    await routeCommand(host, '/search');
    await routeCommand(host, '/search tavily');
    expect(opened).toEqual(['web-search', 'web-search:tavily']);

    await routeCommand(host, '/search status');
    expect(notices.at(-1)).toContain('Tavily');
    expect(notices.at(-1)).toContain('Khóa Vault');

    await routeCommand(host, '/search test');
    expect(tested).toEqual(['tavily']);
    expect(notices.at(-1)).toContain('connected');

    await routeCommand(host, '/search auto');
    expect(updates.at(-1)).toEqual({preference: 'auto'});
  });

  test('selecting a key-required provider without a key opens masked API key prompt, saves encrypted key and activates', async () => {
    const fixture = createStatefulWebSearchFixture();
    let changed = 0;

    const view = await mountWebSearchDialog(fixture, {language: 'vi', onChanged: () => changed++});
    try {
      await settle();
      expect(view.frame()).toContain('Tìm kiếm Web');
      expect(view.frame()).toContain('Tavily');

      // Di chuyển xuống Exa -> Tavily (index 2: Auto, Exa, Tavily) và nhấn Enter.
      await view.press(DOWN);
      await view.press(DOWN);
      await settle();
      await view.press(ENTER);
      await settle();

      // Mở hộp thoại nhập khóa ẩn ký tự cho Tavily.
      expect(view.frame()).toContain('Khóa API Tavily');
      expect(view.frame()).toContain('SecureVault');

      // Gõ khóa API -> không hiển thị nguyên văn trên khung hình.
      const secret = 'tvly-live-secret-987654';
      await view.press(secret);
      await settle();
      expect(view.frame()).not.toContain(secret);

      await view.press(ENTER);
      await settle();

      expect(fixture.updates).toEqual([{setKey: {provider: 'tavily', apiKey: secret}, preference: 'tavily'}]);
      expect(changed).toBe(1);
      expect(view.frame()).toContain('Khóa Vault');
      expect(view.frame()).not.toContain(secret);
    } finally {
      await view.unmount();
    }
  });

  test('Ctrl+T tests connectivity and Ctrl+X removes a saved vault key', async () => {
    const fixture = createStatefulWebSearchFixture({
      preference: 'tavily',
      vaultKeys: {tavily: 'tvly-saved-123'},
    });

    const view = await mountWebSearchDialog(fixture, {language: 'en'});
    try {
      await settle();
      expect(view.frame()).toContain('Tavily');
      expect(view.frame()).toContain('Vault key');

      // Highlight đang đứng sẵn ở Tavily (current=tavily) -> nhấn Ctrl+T kiểm tra kết nối.
      await view.press(CTRL_T);
      await settle();
      expect(fixture.tested).toEqual(['tavily']);
      expect(view.frame()).toContain('tavily connected (42ms, 1 result).');

      // Nhấn Ctrl+X xóa khóa khỏi Vault.
      await view.press(CTRL_X);
      await settle();
      expect(fixture.updates).toContainEqual({clearKey: 'tavily'});
      expect(view.frame()).toContain('Removed Tavily API key from SecureVault.');
    } finally {
      await view.unmount();
    }
  });
});
