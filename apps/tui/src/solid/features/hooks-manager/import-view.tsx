/** @jsxImportSource @opentui/solid */
import {englishHookText, type HookText} from './copy';
import {useTranslateText} from '../../contexts/ui-language';
import {createMemo} from 'solid-js';
import type {
  HookEventName,
  HookHandlerDefinition,
  HookImportCandidate,
  HookImportSource,
  HookSettingsScope,
} from '@cosmew/contracts';
import {
  OpenDialogSelect,
  OpenDialogTabs,
  safeText,
  type OpenDialogSelectKeybind,
  type OpenDialogSelectOption,
  type OpenDialogStatusNotice,
  type OpenDialogTabItem,
} from '../../ui';
import {shortHookPath} from './configured-view';
import {formatDefinitionSummary} from './templates-view';

export interface ImportCandidateRow {
  source: HookImportSource;
  candidate: HookImportCandidate;
}

function isRowUntrusted(row: ImportCandidateRow): boolean {
  return Boolean(row.candidate.untrustedWorkspace || row.source.untrustedWorkspace);
}

function buildImportDetailLines(
  row: ImportCandidateRow | undefined,
  sources: readonly HookImportSource[],
  includeWorkspace: boolean,
  t: HookText = englishHookText,
): readonly string[] {
  if (!row) {
    const problems = sources.flatMap(src => src.problems.map(p => `${src.label}: ${p}`));
    const lines = [
      t(
        'Scans hooks from Claude Code (~/.claude/settings.json), Codex (~/.codex/hooks.json), and Cursor.',
        'Quét hook của Claude Code (~/.claude/settings.json), Codex (~/.codex/hooks.json) và Cursor.',
      ),
      includeWorkspace
        ? t(
            '⚠ Untrusted workspace scan enabled — verify every command before importing.',
            '⚠ Đang quét không gian làm việc chưa được tin cậy. Hãy kiểm tra từng lệnh trước khi nhập.',
          )
        : t(
            'Press Ctrl+W to opt-in to scanning workspace .claude/settings.json (untrusted), or Ctrl+R to rescan.',
            'Nhấn Ctrl+W để quét .claude/settings.json chưa được tin cậy, hoặc Ctrl+R để quét lại.',
          ),
    ];
    if (problems.length > 0) lines.push(`⚠ ${safeText(problems[0]!)}`);
    return lines.slice(0, 3);
  }

  const c = row.candidate;
  const preview = formatDefinitionSummary(c.definition, t);
  const untrusted = isRowUntrusted(row);
  const lines: string[] = [
    `${preview.label}: ${safeText(preview.body)}`,
    [
      t(
        `Source: ${safeText(row.source.label)} (${shortHookPath(row.source.path)})`,
        `Nguồn: ${safeText(row.source.label)} (${shortHookPath(row.source.path)})`,
      ),
      t(
        `Matcher: ${c.matcher ? safeText(c.matcher) : 'all'}`,
        `Quy tắc khớp: ${c.matcher ? safeText(c.matcher) : 'tất cả'}`,
      ),
      c.alreadyConfigured ? t('Already configured', 'Đã cấu hình') : 'New',
      ...(c.flags.length ? [c.flags.join(', ')] : []),
    ].join(' · '),
  ];
  if (untrusted) {
    lines.push(
      t(
        '⚠ Untrusted workspace hook — verify carefully; Local scope keeps SHA-256 trust gate.',
        '⚠ Hook từ không gian làm việc chưa được tin cậy. Hãy kiểm tra kỹ. Phạm vi cục bộ vẫn yêu cầu duyệt mã băm SHA-256.',
      ),
    );
  } else if (row.source.problems.length > 0) {
    lines.push(`⚠ ${safeText(row.source.problems[0]!)}`);
  } else {
    lines.push(
      t(
        'Press Enter to pick User or Local scope and import immediately.',
        'Nhấn Enter để chọn phạm vi người dùng hoặc cục bộ và nhập hook.',
      ),
    );
  }
  return lines.slice(0, 3);
}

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

/** 1-column full-viewport Import Hooks browser discovering hooks from Claude Code / Codex / Cursor. */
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

type ImportScopeChoice = 'user' | 'local' | 'customize' | 'dry-run';

export interface ImportCandidatePickerProps {
  row: ImportCandidateRow;
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  notice?: OpenDialogStatusNotice;
  onImport: (
    scope: HookSettingsScope,
    items: Array<{event: HookEventName; matcher?: string; definition: HookHandlerDefinition}>,
  ) => void;
  onCustomize: (row: ImportCandidateRow) => void;
  onDryRun: (draft: {event: HookEventName; matcher?: string; definition: HookHandlerDefinition}) => void;
  onBack: () => void;
}

/** Scope picker for importing a discovered external hook safely in 1 step. */
export function ImportCandidatePicker(props: ImportCandidatePickerProps) {
  const t = useTranslateText();
  const untrusted = () => isRowUntrusted(props.row);

  const options = createMemo<OpenDialogSelectOption<ImportScopeChoice>[]>(() => {
    const userOption: OpenDialogSelectOption<ImportScopeChoice> = {
      id: 'import-user',
      value: 'user',
      title: t('Import to User (~/.cosmew/settings.json)', 'Nhập vào cài đặt người dùng (~/.cosmew/settings.json)'),
      category: t('Destination Scope', 'Phạm vi lưu'),
      description: untrusted()
        ? t(
            '⚠ Untrusted workspace command — verify carefully before activating in User scope',
            '⚠ Lệnh từ kho mã chưa được tin cậy. Hãy kiểm tra kỹ trước khi bật trong phạm vi người dùng.',
          )
        : t('Personal settings — active immediately', 'Cài đặt cá nhân · Có hiệu lực ngay'),
      footer: untrusted() ? t('Verify ⚠', 'Cần kiểm tra ⚠') : t('Active now', 'Có hiệu lực ngay'),
      footerTone: untrusted() ? 'warning' : 'success',
      disabled: props.busy,
    };
    const localOption: OpenDialogSelectOption<ImportScopeChoice> = {
      id: 'import-local',
      value: 'local',
      title: t(
        'Import to Local (.cosmew/settings.local.json)',
        'Nhập vào cài đặt cục bộ (.cosmew/settings.local.json)',
      ),
      category: t('Destination Scope', 'Phạm vi lưu'),
      description: t(
        'Repository local — stays untrusted until approved in /permissions',
        'Cài đặt cục bộ của kho mã · Chỉ được tin cậy sau khi duyệt trong /permissions',
      ),
      footer: t('SHA-256 trust', 'Cần duyệt mã băm SHA-256'),
      footerTone: 'warning',
      disabled: props.busy,
    };
    // For untrusted workspace hooks, put the safer SHA-256-gated Local scope first.
    const scopeOptions = untrusted() ? [localOption, userOption] : [userOption, localOption];
    return [
      ...scopeOptions,
      {
        id: 'dry-run',
        value: 'dry-run',
        title: t('Dry-run Test before importing', 'Chạy thử mô phỏng trước khi nhập'),
        category: t('Options', 'Tùy chọn'),
        description: t(
          'Validate matcher & schema safely without executing',
          'Kiểm tra quy tắc khớp và cấu trúc mà không thực thi lệnh',
        ),
        footer: t('Safe', 'An toàn'),
        footerTone: 'path',
        disabled: props.busy,
      },
      {
        id: 'customize',
        value: 'customize',
        title: t('Customize before saving', 'Tùy chỉnh trước khi lưu'),
        category: t('Options', 'Tùy chọn'),
        description: t(
          'Open Quick Hook Builder prefilled with this hook',
          'Mở trình tạo nhanh với cấu hình của hook này',
        ),
        footer: t('Builder →', 'Trình tạo →'),
        footerTone: 'accent',
        disabled: props.busy,
      },
    ];
  });

  const handleSelect = (opt: OpenDialogSelectOption<ImportScopeChoice>) => {
    if (props.busy) return;
    const c = props.row.candidate;
    if (opt.value === 'user' || opt.value === 'local') {
      props.onImport(opt.value, [
        {
          event: c.event,
          ...(c.matcher ? {matcher: c.matcher} : {}),
          definition: c.definition,
        },
      ]);
    } else if (opt.value === 'customize') {
      props.onCustomize(props.row);
    } else {
      props.onDryRun({event: c.event, matcher: c.matcher, definition: c.definition});
    }
  };

  const title = () => {
    const c = props.row.candidate;
    return t(
      `Import · ${c.event}${c.matcher ? ` · ${safeText(c.matcher)}` : ''}`,
      `Nhập · ${c.event}${c.matcher ? ` · ${safeText(c.matcher)}` : ''}`,
    );
  };

  return (
    <OpenDialogSelect<ImportScopeChoice>
      title={title()}
      subtitle={safeText(props.row.source.label)}
      filterable={false}
      options={options()}
      notice={props.notice}
      detailLines={() => buildImportDetailLines(props.row, [props.row.source], untrusted(), t)}
      selectLabel={t('import', 'nhập')}
      closeLabel={t('esc back', 'esc quay lại')}
      onSelect={handleSelect}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onClose={props.onBack}
    />
  );
}
