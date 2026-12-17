import {useState} from 'react';
import {Check, Globe, KeyRound, Play, Trash2, X} from 'lucide-react';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import type {Locale} from '@/lib/site-config';
import type {WebSearchDemoState, WebSearchPreference, WebSearchProviderId} from '@/lib/tui-types';

interface WebSearchOverlayProps {
  locale: Locale;
  webSearch: WebSearchDemoState;
  onSelectPreference: (pref: WebSearchPreference) => void;
  onSaveKey: (providerId: WebSearchProviderId, keyValue: string) => void;
  onDeleteKey: (providerId: WebSearchProviderId) => void;
  onTestProvider: (providerId: WebSearchProviderId) => void;
  onClose: () => void;
}

/** Hộp thoại cấu hình Web Search (/search) sát thực tế v0.5.4 (ADR 0201). */
export function WebSearchOverlay({
  locale,
  webSearch,
  onSelectPreference,
  onSaveKey,
  onDeleteKey,
  onTestProvider,
  onClose,
}: WebSearchOverlayProps) {
  const isVi = locale === 'vi';
  const [editingKeyFor, setEditingKeyFor] = useState<WebSearchProviderId | null>(null);
  const [keyDraft, setKeyDraft] = useState('');

  const effective =
    webSearch.preference === 'auto'
      ? (webSearch.providers.find(p => p.hasVaultKey || p.hasEnvKey) ?? webSearch.providers[0]!)
      : (webSearch.providers.find(p => p.id === webSearch.preference) ?? webSearch.providers[0]!);

  const submitKey = () => {
    if (!editingKeyFor || !keyDraft.trim()) return;
    onSaveKey(editingKeyFor, keyDraft.trim());
    setEditingKeyFor(null);
    setKeyDraft('');
  };

  return (
    <div data-testid="tui-web-search-overlay" className="space-y-3 p-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-(--tui-border) pb-2.5">
        <div className="flex items-center gap-2">
          <Globe className="size-3.5 text-(--tui-accent)" aria-hidden="true" />
          <span className="font-semibold text-(--tui-fg)">
            {isVi ? 'Tìm kiếm Web (/search)' : 'Web search (/search)'}
          </span>
          <Badge
            variant="outline"
            className="rounded-full border-(--tui-accent)/50 px-2 py-0 text-[10.5px] text-(--tui-accent)"
          >
            {webSearch.preference === 'auto' ? `Auto → ${effective.label}` : effective.label}
          </Badge>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-[11px] text-(--tui-muted) hover:bg-(--tui-elevated) hover:text-(--tui-fg)"
        >
          <span>esc</span>
          <X className="size-3" />
        </button>
      </div>

      <p className="text-[11px] leading-relaxed text-(--tui-muted)">
        {isVi
          ? 'Ưu tiên Vault > Env. Khóa API lưu mã hóa trong SecureVault theo khóa UUID tất định cho từng nhà cung cấp, không bao giờ ghi ra settings.json hay RemoteStateSnapshot. Thay đổi áp dụng tức thì cho phiên hiện tại và subagent.'
          : 'Precedence: Vault > Env. API keys stay encrypted in SecureVault under a deterministic per-provider UUID key, never written to settings.json or RemoteStateSnapshot. Changes hot-reload for the active session and subagents.'}
      </p>

      {/* Dòng Auto */}
      <button
        type="button"
        onClick={() => onSelectPreference('auto')}
        className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left transition-colors ${
          webSearch.preference === 'auto'
            ? 'border-(--tui-accent) bg-(--tui-elevated) text-(--tui-fg)'
            : 'border-(--tui-border) bg-(--tui-panel) text-(--tui-muted) hover:text-(--tui-fg)'
        }`}
      >
        <div>
          <div className="font-medium text-(--tui-fg)">
            {webSearch.preference === 'auto' ? '❯ ' : '  '}
            {isVi ? 'Tự động (Khuyên dùng)' : 'Auto (Recommended)'}
          </div>
          <div className="text-[10.5px] text-(--tui-muted)">
            {isVi
              ? `Đang chọn ${effective.label} · ưu tiên nhà cung cấp có khóa SecureVault → Env → Exa miễn phí`
              : `Currently using ${effective.label} · prefers SecureVault key → Env → Exa free tier`}
          </div>
        </div>
        {webSearch.preference === 'auto' ? <Check className="size-3.5 text-(--tui-accent)" /> : null}
      </button>

      {/* 4 nhà cung cấp thật */}
      <div className="space-y-1.5">
        {webSearch.providers.map(provider => {
          const isPinned = webSearch.preference === provider.id;
          const isEffective = effective.id === provider.id;
          const authBadge = provider.hasVaultKey
            ? 'SecureVault'
            : provider.hasEnvKey
              ? provider.envVar
              : provider.keylessFreeTier
                ? isVi
                  ? 'Miễn phí (không cần key)'
                  : 'Free tier (keyless)'
                : isVi
                  ? 'Chưa cấu hình'
                  : 'Not configured';

          return (
            <div
              key={provider.id}
              className={`rounded-lg border px-3 py-2.5 transition-colors ${
                isPinned ? 'border-(--tui-accent) bg-(--tui-elevated)' : 'border-(--tui-border) bg-(--tui-panel)'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onSelectPreference(provider.id)}
                  className="flex min-w-0 flex-1 cursor-pointer flex-col items-start text-left"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-(--tui-fg)">
                      {isPinned ? '❯ ' : ''}
                      {provider.label}
                    </span>
                    <Badge
                      variant="outline"
                      className={`rounded-full px-2 py-0 text-[10px] ${
                        provider.hasVaultKey
                          ? 'border-(--tui-diff-add)/60 text-(--tui-diff-add)'
                          : 'border-(--tui-border) text-(--tui-muted)'
                      }`}
                    >
                      {authBadge}
                    </Badge>
                    {isEffective ? (
                      <span className="text-[10px] text-(--tui-accent)">{isVi ? '● Đang hoạt động' : '● Active'}</span>
                    ) : null}
                  </div>
                  <span className="mt-0.5 truncate text-[10.5px] text-(--tui-muted)">{provider.endpoint}</span>
                </button>

                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      setEditingKeyFor(provider.id);
                      setKeyDraft('');
                    }}
                    className="h-6 rounded border-(--tui-border) bg-(--tui-bg) px-2 font-mono text-[10.5px] text-(--tui-fg) shadow-none hover:border-(--tui-accent)"
                  >
                    <KeyRound className="size-3" />
                    <span>
                      {provider.hasVaultKey ? (isVi ? 'Đổi key' : 'Update key') : isVi ? 'Nhập key' : 'Set key'}
                    </span>
                  </Button>
                  {provider.hasVaultKey ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => onDeleteKey(provider.id)}
                      className="h-6 rounded border-(--tui-border) bg-(--tui-bg) px-2 font-mono text-[10.5px] text-(--tui-muted) shadow-none hover:border-(--tui-diff-remove) hover:text-(--tui-diff-remove)"
                    >
                      <Trash2 className="size-3" />
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => onTestProvider(provider.id)}
                    className="h-6 rounded border-(--tui-border) bg-(--tui-bg) px-2 font-mono text-[10.5px] text-(--tui-info) shadow-none hover:border-(--tui-info)"
                  >
                    <Play className="size-2.5" />
                    <span>Ctrl+T</span>
                  </Button>
                </div>
              </div>

              {provider.lastTest ? (
                <div
                  className={`mt-1.5 border-t border-(--tui-border) pt-1.5 text-[10.5px] ${
                    provider.lastTest.ok ? 'text-(--tui-diff-add)' : 'text-(--tui-diff-remove)'
                  }`}
                >
                  {provider.lastTest.ok ? '✓ ' : '✕ '}
                  {provider.lastTest.message[locale]} ({provider.lastTest.latencyMs}ms)
                </div>
              ) : null}

              {editingKeyFor === provider.id ? (
                <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-(--tui-border) pt-2">
                  <input
                    type="password"
                    value={keyDraft}
                    onChange={e => setKeyDraft(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') submitKey();
                      if (e.key === 'Escape') setEditingKeyFor(null);
                    }}
                    placeholder={
                      isVi ? `Dán ${provider.envVar} (che ký tự)...` : `Paste ${provider.envVar} (masked)...`
                    }
                    className="min-w-[180px] flex-1 rounded border border-(--tui-accent) bg-(--tui-bg) px-2.5 py-1 font-mono text-[11px] text-(--tui-fg) focus:outline-none"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={submitKey}
                    className="h-6 rounded border-(--tui-accent) bg-(--tui-elevated) px-2.5 font-mono text-[10.5px] text-(--tui-fg) shadow-none"
                  >
                    {isVi ? 'Lưu vào Vault' : 'Save to Vault'}
                  </Button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-(--tui-border) pt-2 text-[10.5px] text-(--tui-muted)">
        <span>
          {isVi
            ? 'Enter ghim · Ctrl+K nhập key · Ctrl+T kiểm tra · Ctrl+X xoá key'
            : 'Enter pin · Ctrl+K set key · Ctrl+T test · Ctrl+X clear key'}
        </span>
        <span>~/.cosmew/settings.json</span>
      </div>
    </div>
  );
}
