/** @jsxImportSource @opentui/solid */
import {englishHookText, type HookText, hookTemplateCopy, hookTemplateRequirement} from './copy';
import {useTranslateText} from '../../contexts/ui-language';
import {createMemo} from 'solid-js';
import type {
  HookEventName,
  HookHandlerDefinition,
  HookSettingsScope,
  HookTemplate,
  HookTemplateCategory,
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

type DisplayTemplateGroup = 'Safety' | 'Formatting' | 'Testing' | 'Notifications' | 'Context';

const GROUP_ORDER: Readonly<Record<DisplayTemplateGroup, number>> = {
  Safety: 0,
  Formatting: 1,
  Testing: 2,
  Notifications: 3,
  Context: 4,
};

const TEMPLATE_GROUP_NAMES: Record<DisplayTemplateGroup, string> = {
  Safety: 'An toàn',
  Formatting: 'Định dạng',
  Testing: 'Kiểm thử',
  Notifications: 'Thông báo',
  Context: 'Ngữ cảnh',
};

function templateGroupLabel(group: DisplayTemplateGroup, t: HookText): string {
  return t(group, TEMPLATE_GROUP_NAMES[group]);
}

export function templateCategoryGroup(category: HookTemplateCategory): DisplayTemplateGroup {
  switch (category) {
    case 'security':
    case 'audit':
      return 'Safety';
    case 'formatting':
      return 'Formatting';
    case 'quality':
    case 'verification':
      return 'Testing';
    case 'notifications':
      return 'Notifications';
    case 'context':
      return 'Context';
  }
}

export function formatDefinitionSummary(
  definition: HookHandlerDefinition,
  t: HookText = englishHookText,
): {label: string; body: string} {
  switch (definition.type) {
    case 'command':
      return {label: t('Command', 'Lệnh'), body: definition.command};
    case 'http':
      return {label: t('HTTP Webhook', 'Webhook HTTP'), body: definition.url};
    case 'prompt':
      return {label: t('Prompt', 'Lời nhắc'), body: definition.prompt};
    case 'agent':
      return {label: t('Agent Prompt', 'Lời nhắc cho tác nhân'), body: definition.prompt};
    case 'mcp_tool':
      return {label: t('MCP Tool', 'Công cụ MCP'), body: `${definition.server}/${definition.tool}`};
  }
}

function formatDefinitionFlags(definition: HookHandlerDefinition): string {
  const flags: string[] = [];
  if ('async' in definition && definition.async) flags.push('async');
  if (definition.onFailure === 'block') flags.push('onFailure: block');
  if (definition.timeout !== undefined) flags.push(`${definition.timeout}s`);
  return flags.join(' · ');
}

function buildTemplateDetailLines(tpl: HookTemplate | undefined, t: HookText = englishHookText): readonly string[] {
  if (!tpl) {
    return [
      t(
        'Type to fuzzy-search 14 battle-tested templates across Safety, Formatting, Testing, Notifications & Context.',
        'Nhập để tìm trong 14 mẫu về an toàn, định dạng, kiểm thử, thông báo và ngữ cảnh.',
      ),
    ];
  }
  const preview = formatDefinitionSummary(tpl.definition, t);
  const flags = formatDefinitionFlags(tpl.definition);
  const lines: string[] = [
    `${preview.label}: ${safeText(preview.body)}`,
    [
      t(`Event: ${tpl.event}`, `Sự kiện: ${tpl.event}`),
      t(
        `Matcher: ${tpl.matcher ? safeText(tpl.matcher) : 'all'}`,
        `Quy tắc khớp: ${tpl.matcher ? safeText(tpl.matcher) : 'tất cả'}`,
      ),
      t(
        `Category: ${templateCategoryGroup(tpl.category)}`,
        `Nhóm: ${templateGroupLabel(templateCategoryGroup(tpl.category), t)}`,
      ),
      ...(flags ? [flags] : []),
    ].join(' · '),
  ];
  if (tpl.requirements?.length) {
    lines.push(
      `${t('Requires', 'Yêu cầu')}: ${safeText(tpl.requirements.map(requirement => hookTemplateRequirement(requirement, t)).join(', '))}`,
    );
  } else if (tpl.notes) {
    lines.push(safeText(hookTemplateCopy(tpl, t).notes ?? tpl.notes));
  } else {
    lines.push(
      t(
        'Press Enter to install to User (active now) or Local (SHA-256 trust), or customize.',
        'Nhấn Enter để cài vào phạm vi người dùng (có hiệu lực ngay), cục bộ (cần duyệt SHA-256) hoặc để tùy chỉnh.',
      ),
    );
  }
  return lines.slice(0, 3);
}

export interface TemplatesBrowserViewProps<TTab extends string = string> {
  templates: readonly HookTemplate[];
  loading: boolean;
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
  onPickTemplate: (template: HookTemplate) => void;
  onQuickTest: (draft: {event: HookEventName; matcher?: string; definition: HookHandlerDefinition}) => void;
  onOpenAdd: () => void;
  onReload: () => void;
  onClose: () => void;
}

/** 1-column full-viewport Templates catalog grouped into Safety, Formatting, Testing, Notifications & Context. */
export function TemplatesBrowserView<TTab extends string = string>(props: TemplatesBrowserViewProps<TTab>) {
  const t = useTranslateText();
  const sortedTemplates = createMemo(() => {
    const copy = props.templates.map((tpl, idx) => ({tpl, idx, group: templateCategoryGroup(tpl.category)}));
    copy.sort((a, b) => {
      const diff = GROUP_ORDER[a.group] - GROUP_ORDER[b.group];
      return diff !== 0 ? diff : a.idx - b.idx;
    });
    return copy;
  });

  const options = createMemo<OpenDialogSelectOption<HookTemplate>[]>(() =>
    sortedTemplates().map(({tpl, group}) => {
      const preview = formatDefinitionSummary(tpl.definition, t);
      const copy = hookTemplateCopy(tpl, t);
      const trigger = tpl.matcher ? `${tpl.event} (${safeText(tpl.matcher)})` : tpl.event;
      return {
        id: tpl.id,
        value: tpl,
        title: safeText(copy.name),
        description: `${trigger} · ${safeText(copy.description)}`,
        category: templateGroupLabel(group, t),
        footer: tpl.installed ? t('Installed ✓', 'Đã cài ✓') : t('Install', 'Cài'),
        footerTone: tpl.installed ? 'success' : 'accent',
        searchText: [
          tpl.name === copy.name ? undefined : tpl.name,
          tpl.category,
          tpl.definition.type,
          preview.body,
          ...tpl.tags,
        ]
          .filter(Boolean)
          .join(' '),
      };
    }),
  );

  const keybinds = createMemo<readonly OpenDialogSelectKeybind<HookTemplate>[]>(() => [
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
        const tpl = active.value;
        props.onQuickTest({event: tpl.event, matcher: tpl.matcher, definition: tpl.definition});
      },
    },
    {
      id: 'refresh',
      chord: 'ctrl+r',
      title: t('refresh', 'làm mới'),
      disabled: props.busy,
      onTrigger: () => props.onReload(),
    },
  ]);

  return (
    <OpenDialogSelect<HookTemplate, TTab>
      title={t('Templates', 'Mẫu')}
      placeholder={t(
        'Search 14 hook templates (safety, prettier, tests, slack, git)…',
        'Tìm trong 14 mẫu hook (an toàn, prettier, kiểm thử, slack, git)…',
      )}
      options={options()}
      loading={props.loading && props.templates.length === 0}
      loadingText={t('Loading hook templates…', 'Đang tải các mẫu hook…')}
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
        'No hook templates available. Press Ctrl+R to reload or Ctrl+A to build a custom hook.',
        'Chưa có mẫu hook. Nhấn Ctrl+R để tải lại hoặc Ctrl+A để tạo hook riêng.',
      )}
      noMatchText={t(
        'No matching templates. Press Esc to clear search.',
        'Không tìm thấy mẫu phù hợp. Nhấn Esc để xóa bộ lọc.',
      )}
      notice={props.notice}
      detailLines={active => buildTemplateDetailLines(active?.value, t)}
      selectLabel={active => (active ? t('install', 'cài') : undefined)}
      onSelect={opt => {
        if (!props.busy) props.onPickTemplate(opt.value);
      }}
      keybinds={keybinds()}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onClose={props.onClose}
    />
  );
}

type TemplateInstallChoice = 'user' | 'local' | 'customize' | 'dry-run';

export interface TemplateInstallPickerProps {
  template: HookTemplate;
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  notice?: OpenDialogStatusNotice;
  onInstall: (template: HookTemplate, scope: HookSettingsScope) => void;
  onCustomize: (template: HookTemplate) => void;
  onDryRun: (draft: {event: HookEventName; matcher?: string; definition: HookHandlerDefinition}) => void;
  onBack: () => void;
}

/** Concise scope picker opened on Enter in Templates: 1-step User/Local install or Customize before saving. */
export function TemplateInstallPicker(props: TemplateInstallPickerProps) {
  const t = useTranslateText();
  const options = createMemo<OpenDialogSelectOption<TemplateInstallChoice>[]>(() => [
    {
      id: 'install-user',
      value: 'user',
      title: t('User (~/.cosmew/settings.json)', 'Người dùng (~/.cosmew/settings.json)'),
      category: t('Install Scope', 'Phạm vi cài đặt'),
      description: t('Personal settings — active immediately', 'Cài đặt cá nhân · Có hiệu lực ngay'),
      footer: t('Active now', 'Có hiệu lực ngay'),
      footerTone: 'success',
      disabled: props.busy,
    },
    {
      id: 'install-local',
      value: 'local',
      title: t('Local (.cosmew/settings.local.json)', 'Cục bộ (.cosmew/settings.local.json)'),
      category: t('Install Scope', 'Phạm vi cài đặt'),
      description: t(
        'Repository local — requires SHA-256 trust in /permissions',
        'Cài đặt cục bộ của kho mã · Cần duyệt mã băm SHA-256 trong /permissions',
      ),
      footer: t('SHA-256 trust', 'Cần duyệt mã băm SHA-256'),
      footerTone: 'warning',
      disabled: props.busy,
    },
    {
      id: 'customize',
      value: 'customize',
      title: t('Customize before saving', 'Tùy chỉnh trước khi lưu'),
      category: t('Options', 'Tùy chọn'),
      description: t(
        'Open Quick Hook Builder prefilled with this template',
        'Mở trình tạo nhanh với cấu hình của mẫu này',
      ),
      footer: t('Builder →', 'Trình tạo →'),
      footerTone: 'accent',
      disabled: props.busy,
    },
    {
      id: 'dry-run',
      value: 'dry-run',
      title: t('Dry-run Test', 'Chạy thử mô phỏng'),
      category: t('Options', 'Tùy chọn'),
      description: t(
        'Preview matcher & validation safely without executing',
        'Xem thử quy tắc khớp và kiểm tra cấu hình mà không thực thi lệnh',
      ),
      footer: t('Safe', 'An toàn'),
      footerTone: 'path',
      disabled: props.busy,
    },
  ]);

  const handleSelect = (opt: OpenDialogSelectOption<TemplateInstallChoice>) => {
    if (props.busy) return;
    const tpl = props.template;
    if (opt.value === 'user' || opt.value === 'local') {
      props.onInstall(tpl, opt.value);
    } else if (opt.value === 'customize') {
      props.onCustomize(tpl);
    } else {
      props.onDryRun({event: tpl.event, matcher: tpl.matcher, definition: tpl.definition});
    }
  };

  return (
    <OpenDialogSelect<TemplateInstallChoice>
      title={t(
        `Install · ${safeText(props.template.name)}`,
        `Cài · ${safeText(hookTemplateCopy(props.template, t).name)}`,
      )}
      subtitle={`${props.template.event}${props.template.matcher ? ` · ${safeText(props.template.matcher)}` : ''}`}
      filterable={false}
      options={options()}
      notice={props.notice}
      detailLines={() => buildTemplateDetailLines(props.template, t)}
      selectLabel={t('confirm', 'xác nhận')}
      closeLabel={t('esc back', 'esc quay lại')}
      onSelect={handleSelect}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onClose={props.onBack}
    />
  );
}
