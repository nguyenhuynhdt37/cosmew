import type {HookHandlerDefinition, HookTemplate, HookTemplateCategory} from '@cosmew/contracts';
import {safeText} from '../../../ui/primitives/text-layout';
import {englishHookText, hookTemplateCopy, hookTemplateRequirement, type HookText} from '../copy';

export type DisplayTemplateGroup = 'Safety' | 'Formatting' | 'Testing' | 'Notifications' | 'Context';

export const TEMPLATE_GROUP_ORDER: Readonly<Record<DisplayTemplateGroup, number>> = {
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

export function templateGroupLabel(group: DisplayTemplateGroup, t: HookText): string {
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

export function formatDefinitionFlags(definition: HookHandlerDefinition): string {
  const flags: string[] = [];
  if ('async' in definition && definition.async) flags.push('async');
  if (definition.onFailure === 'block') flags.push('onFailure: block');
  if (definition.timeout !== undefined) flags.push(`${definition.timeout}s`);
  return flags.join(' · ');
}

export function buildTemplateDetailLines(
  tpl: HookTemplate | undefined,
  t: HookText = englishHookText,
): readonly string[] {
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
