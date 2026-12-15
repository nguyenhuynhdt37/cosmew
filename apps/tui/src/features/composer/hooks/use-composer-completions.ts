import {createMemo, createResource} from 'solid-js';
import {callClient, isRemoteClient} from '../../../platform/client-call';
import type {CosmewClient} from '../../../contexts/client';
import {safeText} from '../../../ui/primitives/text-line';
import {useTranslateText} from '../../../contexts/ui-language';
import {completionContext, getCompletions, useAutocomplete, type Completion} from '../../autocomplete/main';
import {createPasteState, replaceRange, type PasteState} from '../../paste/main';
import {moveTo} from '../logic';

export interface ComposerCompletionOptions {
  client: CosmewClient;
  reactiveRevision: () => unknown;
  tick: () => number;
  busy: () => boolean;
  workspaceAccess: () => boolean;
  messageCount: () => number;
  startupSuggestionProp: () => string | false | undefined;
  draft: () => PasteState;
  getDraft: () => PasteState;
  changeDraft: (next: PasteState, showMenu?: boolean) => void;
  vimEnabled: () => boolean;
  vimMode: () => string;
  isSearchOpen: () => boolean;
  hasShortcuts: () => boolean;
  isFooterActive: () => boolean;
}

export function useComposerCompletions(options: ComposerCompletionOptions) {
  const {client} = options;
  const tr = useTranslateText();
  const menu = useAutocomplete();

  const context = createMemo(() => completionContext(options.draft().value, options.draft().cursor));
  const canComplete = createMemo(() => {
    options.tick();
    return !!context() && !options.isSearchOpen() && (!options.vimEnabled() || options.vimMode() === 'INSERT');
  });
  const completionActive = createMemo(() => {
    const ctx = context();
    return canComplete() && !menu.dismissed && !!ctx && (!ctx.midPrompt || !!ctx.query || menu.expanded);
  });
  const needsSkills = createMemo(() => {
    options.reactiveRevision();
    const ctx = context();
    return completionActive() && (ctx?.prefix === '/' || ctx?.prefix === '$') && client.toolsEnabled();
  });
  // Filter the same catalog while a completion menu is open. The SDK still validates a skill when submitted.
  const completionSkills = createMemo(() => {
    if (!needsSkills()) return [];
    try {
      return client.skills().skills.filter(skill => skill.visibility !== 'off');
    } catch {
      return undefined;
    }
  });
  const needsMcpPrompts = createMemo(() => {
    options.reactiveRevision();
    return completionActive() && context()?.prefix === '/' && client.toolsEnabled();
  });
  const completionMcpPrompts = createMemo(() => {
    if (!needsMcpPrompts()) return [];
    try {
      return client.mcpPrompts?.() ?? [];
    } catch {
      return [];
    }
  });
  const [remoteFiles] = createResource(
    () => {
      const ctx = context();
      return isRemoteClient(client) && completionActive() && options.workspaceAccess() && ctx?.prefix === '@'
        ? ctx.query
        : false;
    },
    query => callClient(client, 'listWorkspaceFiles', query),
  );
  const completionData = createMemo(() => {
    const ctx = context();
    if (!ctx || !completionActive()) return {items: [] as Completion[], error: ''};
    try {
      const files =
        ctx.prefix === '@' && options.workspaceAccess()
          ? isRemoteClient(client)
            ? (remoteFiles() ?? [])
            : client.listWorkspaceFiles(ctx.query)
          : [];
      return {
        items: getCompletions(ctx, completionSkills(), files, completionMcpPrompts()),
        error:
          ctx.prefix === '@' && !options.workspaceAccess()
            ? tr('Approve this folder to suggest workspace files.', 'Cho phép truy cập thư mục để nhận gợi ý tệp.')
            : '',
      };
    } catch {
      return {
        items: [] as Completion[],
        error: tr(
          'Workspace suggestions unavailable from this SDK backend.',
          'Backend SDK này không cung cấp gợi ý tệp trong thư mục làm việc.',
        ),
      };
    }
  });
  const items = () => completionData().items;
  const selected = createMemo(() => {
    const list = items();
    return menu.selected === null
      ? list.findIndex(item => item.autoSelect !== false)
      : Math.min(menu.selected, list.length - 1);
  });
  const startupSuggestion = createMemo(() => {
    options.tick();
    options.reactiveRevision();
    return !options.busy() &&
      !options.draft().value &&
      !options.isSearchOpen() &&
      !options.hasShortcuts() &&
      !options.isFooterActive() &&
      options.messageCount() === 0 &&
      (!options.vimEnabled() || options.vimMode() === 'INSERT') &&
      !client.imageAttachments().length
      ? (options.startupSuggestionProp() ?? tr('Explain this codebase', 'Giải thích mã nguồn này')) || undefined
      : undefined;
  });
  const acceptStartupSuggestion = () => {
    const suggestion = startupSuggestion();
    if (!suggestion || options.getDraft().value) return false;
    options.changeDraft(createPasteState(suggestion), false);
    return true;
  };
  const complete = (currentDraft: PasteState, item: Completion) => {
    const active = completionContext(currentDraft.value, currentDraft.cursor);
    if (!active) return currentDraft;
    const tail = currentDraft.value.slice(currentDraft.cursor);
    const suffixPattern = active.prefix === '/' ? /^\S*/ : active.prefix === ':' ? /^[a-z0-9_+-]*:?/i : /^[^\s@$]*/;
    const suffix = suffixPattern.exec(tail)?.[0] ?? '';
    const end = currentDraft.cursor + suffix.length;
    const separator = currentDraft.value[end] ?? '';
    const replacement = /\s/.test(separator) ? item.replacement.trimEnd() : item.replacement;
    const completed = replaceRange(currentDraft, active.start, end, replacement);
    const advance = item.replacement.endsWith(' ') && (separator === ' ' || separator === '\t');
    return advance ? moveTo(completed, completed.cursor + 1) : completed;
  };
  const acceptCompletion = (item: Completion) => options.changeDraft(complete(options.getDraft(), item), false);

  return {
    menu,
    context,
    canComplete,
    completionActive,
    items,
    selected,
    startupSuggestion,
    acceptStartupSuggestion,
    complete,
    acceptCompletion,
    completionRunsCommand: () => {
      const ctx = context();
      return completionActive() && ctx?.prefix === '/' && !ctx.midPrompt;
    },
    completionError: () => {
      const data = completionData();
      const ctx = context();
      return (
        data.error ||
        (completionActive() && ctx?.prefix === '/' && !ctx.midPrompt && !ctx.previousSkills && !data.items.length
          ? tr(
              `No commands match "/${safeText(ctx.query).slice(0, 80)}"`,
              `Không có lệnh khớp với "/${safeText(ctx.query).slice(0, 80)}"`,
            )
          : '')
      );
    },
  };
}
