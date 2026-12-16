/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import type {HookEventName, HookHandlerDefinition, HookImportSource} from '@cosmew/contracts';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {OpenDialogTabs, type OpenDialogStatusNotice, type OpenDialogTabItem} from '../../../ui/dialog/open-dialog';
import {safeText} from '../../../ui/primitives/text-line';
import type {OpenDialogSelectKeybind, OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {ImportCandidateRow} from '../types';
import {buildImportDetailLines, isRowUntrusted} from './import-helpers';

export interface ImportHooksViewProps<TTab extends string = string> {
  sources: readonly HookImportSource[];
  loading: boolean;
  includeWorkspace: boolean;
  tabs: readonly OpenDialogTabItem<TTab>[];
  selectedTab: TTab;
  onSelectTab: (tab: TTab) => void;
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  query?: string;
  onQueryChange?: (query: string) => void;
  notice?: OpenDialogStatusNotice;
  onRawPaste?: (text: string) => boolean;
  onPickCandidate: (row: ImportCandidateRow) => void;
  onImportAllTrusted: (
    items: Array<{event: HookEventName; matcher?: string; definition: HookHandlerDefinition}>,
  ) => void;
  onQuickTest: (draft: {event: HookEventName; matcher?: string; definition: HookHandlerDefinition}) => void;
  onToggleWorkspace: () => void;
  onOpenAdd: () => void;
  onRescan: () => void;
  onClose: () => void;
}

/** Trình duyệt Import Hooks 1 cột toàn viewport giúp phát hiện hook từ Claude Code / Codex / Cursor. */
export function ImportHooksView<TTab extends string = string>(props: ImportHooksViewProps<TTab>) {
  const t = useTranslateText();
  const flatRows = createMemo<readonly ImportCandidateRow[]>(() =>
    props.sources.flatMap(source => source.candidates.map(candidate => ({source, candidate}))),
  );

  const trustedNewRows = createMemo(() =>
    flatRows().filter(row => !row.candidate.alreadyConfigured && !isRowUntrusted(row)),
  );

  const options = createMemo<OpenDialogSelectOption<ImportCandidateRow>[]>(() =>
    flatRows().map(row => {
      const c = row.candidate;
      const untrusted = isRowUntrusted(row);
      const title = c.matcher ? `${c.event} · ${safeText(c.matcher)}` : c.event;
      const category = row.source.untrustedWorkspace
        ? t(`${safeText(row.source.label)} ⚠ Untrusted`, `${safeText(row.source.label)} ⚠ Chưa được tin cậy`)
        : safeText(row.source.label);
      return {
        id: c.id,
        value: row,
        title,
        description: safeText(c.summary),
        category,
        footer: untrusted
          ? t('Untrusted ⚠', 'Chưa được tin cậy ⚠')
          : c.alreadyConfigured
            ? t('Configured ✓', 'Đã cấu hình ✓')
            : t('Ready', 'Sẵn sàng'),
        footerTone: untrusted ? 'warning' : c.alreadyConfigured ? 'dim' : 'success',
        searchText: [
          row.source.label,
          row.source.path,
          c.event,
          c.matcher ?? '',
          c.summary,
          c.origin,
          c.definition.type,
          ...c.flags,
          untrusted ? t('untrusted workspace', 'không gian làm việc chưa được tin cậy') : '',
        ].join(' '),
      };
    }),
  );

  const effectiveNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (props.notice) return props.notice;
    if (props.includeWorkspace) {
      return {
        text: t(
          'Untrusted workspace scan enabled (.claude/settings.json) — review every command before importing.',
          'Đang quét .claude/settings.json chưa được tin cậy. Hãy kiểm tra từng lệnh trước khi nhập.',
        ),
        tone: 'warning',
      };
    }
    return undefined;
  });

  const keybinds = createMemo<readonly OpenDialogSelectKeybind<ImportCandidateRow>[]>(() => [
    {
      id: 'add',
      chord: 'ctrl+a',
      title: t('add', 'thêm'),
      disabled: props.busy,
      onTrigger: () => props.onOpenAdd(),
    },
    {
      id: 'test',
      chord: 'ctrl+t',
      title: t('test', 'chạy thử'),
      disabled: active => props.busy || !active,
      onTrigger: active => {
        if (!active) return;
        const c = active.value.candidate;
        props.onQuickTest({event: c.event, matcher: c.matcher, definition: c.definition});
      },
    },
    {
      id: 'import-all',
      chord: 'ctrl+i',
      title: t(`import all (${trustedNewRows().length})`, `nhập tất cả (${trustedNewRows().length})`),
      tone: 'success',
      hidden: () => trustedNewRows().length === 0,
      disabled: props.busy,
      onTrigger: () => {
        const items = trustedNewRows().map(r => ({
          event: r.candidate.event,
          ...(r.candidate.matcher ? {matcher: r.candidate.matcher} : {}),
          definition: r.candidate.definition,
        }));
        if (items.length > 0) props.onImportAllTrusted(items);
      },
    },
    {
      id: 'workspace',
      chord: 'ctrl+w',
      title: props.includeWorkspace ? t('hide ws', 'ẩn kho mã') : t('scan ws', 'quét kho mã'),
      tone: props.includeWorkspace ? 'warning' : undefined,
      disabled: props.busy,
      onTrigger: () => props.onToggleWorkspace(),
    },
    {
      id: 'refresh',
      chord: 'ctrl+r',
      title: t('rescan', 'quét lại'),
      disabled: props.busy,
      onTrigger: () => props.onRescan(),
    },
  ]);

  return (
    <OpenDialogSelect<ImportCandidateRow, TTab>
      title={t('Import Hooks', 'Nhập hook')}
      placeholder={t(
        'Search discovered hooks from Claude Code, Codex, Cursor…',
        'Tìm hook phát hiện từ Claude Code, Codex, Cursor…',
      )}
      options={options()}
      loading={props.loading && flatRows().length === 0}
      loadingText={t(
        'Scanning Claude Code, Codex, and Cursor hook configs…',
        'Đang quét cấu hình hook của Claude Code, Codex và Cursor…',
      )}
      query={props.query}
      onQueryChange={props.onQueryChange}
      onRawPaste={props.onRawPaste}
      tabs={props.embedded ? undefined : props.tabs}
      selectedTab={props.embedded ? undefined : props.selectedTab}
      onSelectTab={props.embedded ? undefined : props.onSelectTab}
      subheader={
        props.embedded ? (
          <OpenDialogTabs
            tabs={props.tabs}
            selected={props.selectedTab}
            onSelect={props.onSelectTab}
            width={props.width}
            isActive={props.isActive && !props.busy}
          />
        ) : undefined
      }
      emptyText={t(
        'No external hooks detected in Claude Code or Codex configs. Press Ctrl+W to opt-in to workspace scan, or Ctrl+R to rescan.',
        'Không tìm thấy hook bên ngoài trong cấu hình Claude Code hoặc Codex. Nhấn Ctrl+W để quét kho mã hoặc Ctrl+R để quét lại.',
      )}
      noMatchText={t(
        'No matching import candidates. Press Esc to clear search.',
        'Không tìm thấy hook phù hợp để nhập. Nhấn Esc để xóa bộ lọc.',
      )}
      notice={effectiveNotice()}
      detailLines={active => buildImportDetailLines(active?.value, props.sources, props.includeWorkspace, t)}
      selectLabel={active => (active ? 'import' : undefined)}
      onSelect={opt => {
        if (!props.busy) props.onPickCandidate(opt.value);
      }}
      keybinds={keybinds()}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onClose={props.onClose}
    />
  );
}
