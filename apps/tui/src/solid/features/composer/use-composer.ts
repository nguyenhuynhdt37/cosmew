import {callClient, isRemoteClient} from '../../hooks/client-call';
import type {PromptHistoryEntry, PromptHistoryScope, RemoteCosmewClient} from '@cosmew/sdk';
import {createEffect, createMemo, createResource, createSignal, on, onCleanup} from 'solid-js';
import {usePaste} from '@opentui/solid';
import {FutrynError, isSyntheticSystemNotification} from '@cosmew/contracts';
import {isSlashCommandInput, parseSlashCommand, type FutrynClient} from '@cosmew/sdk';
import {VIM_COMMANDS} from '../../../core/hooks/keymap/defaults';
import {isPrintable, type Keystroke} from '../../../core/hooks/keymap/keystroke';
import {keymapStore} from '../../../core/hooks/keymap/store';
import {sessionTasks} from '../../../core/features/background-tasks/tasks';
import {looksLikeImageDrop} from '../../../image-drop';
import {useClientEvents, useClientState, type CosmewClient} from '../../contexts/client';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings} from '../../contexts/keymap';
import type {Key} from '../../core/key';
import {safeText} from '../../ui';
import {completionContext, getCompletions, useAutocomplete, type Completion} from '../autocomplete';
import {recordHistory, useHistory} from '../history';
import {createPasteState, expandPastes, insertPaste, replaceRange, type PasteState} from '../paste';
import {footerShortcutColumns} from '../../../core/features/help/logic';
import {
  edit,
  editSpan,
  emojiShortcode,
  insertText,
  lineEdge,
  moveCursor,
  moveTo,
  spanText,
  verticalMove,
  wordLeft,
  wordRight,
  type EditAction,
} from '../../../core/features/composer/logic';
import {createVimState, reconcileVim, stepVim, vimSelection} from '../../../core/features/composer/vim';

export type SubmitAcceptance = void | boolean;
export interface ComposerOptions {
  /** Host checks startup gates, routes transcript, starts/owns the SDK iterator and returns at acceptance. */
  onSubmit: (content: string) => SubmitAcceptance | Promise<SubmitAcceptance>;
  onCommand?: (command: string) => SubmitAcceptance | Promise<SubmitAcceptance>;
  /** Optional until the SDK exposes a mediated memory-write API. Never writes files in the TUI. */
  onRemember?: (content: string) => SubmitAcceptance | Promise<SubmitAcceptance>;
  onShellStart?: (command: string) => string | void;
  onShellError?: (code: string) => void;
  onShellResult?: (result: Awaited<ReturnType<FutrynClient['runShellCommand']>>) => void;
  onShellOutput?: NonNullable<Parameters<FutrynClient['runShellCommand']>[1]>['onOutput'];
  onToggleTasks?: () => void;
  /** Esc Esc on an empty input: the host opens the rewind list. Without it the key reports "Not implemented". */
  onRewind?: () => void;
  /** Ctrl+G, Ctrl+Z and Ctrl+V need a host bridge; without one they report "Not implemented" and change nothing. */
  onEditor?: () => void;
  onSuspend?: () => void;
  /** A visible sibling panel can yield focus to the draft on bracketed paste. */
  onPasteFocus?: () => boolean;
  onPasteImage?: () => void;
  onReadClipboardImage?: () => Promise<Parameters<FutrynClient['attachImage']>[0] | undefined>;
  onReadDroppedImages?: (text: string) => Promise<{
    images: Parameters<FutrynClient['attachImage']>[0][];
    remainingText: string;
    rejected?: string;
  } | null>;
  onBackgroundTask?: () => void;
  onOpenBackgroundTasks?: (taskId?: string) => void;
  /** Ctrl+X Ctrl+S: the host transfers/interrupts the turn through SDK sendQueuedNow and drains the inbox. */
  onSendQueuedNow?: () => void;
  /** Ctrl+L: repaint the whole screen. */
  onRedraw?: () => void;
  /** Footer: Enter / ↓ on the selected agent opens the agents panel. */
  onOpenAgents?: (taskId?: string) => void;
  /** Optional extra shells owned by a legacy host; SDK backgroundTasks supplies the normal count. */
  backgroundShells?: number;
  onNotice?: (message: string) => void;
  busy?: boolean;
  isActive?: boolean;
  /** Set only after folder consent; the SDK list API does not enforce this UI gate. */
  workspaceAccess?: boolean;
  transcriptItems?: boolean;
  initialValue?: string;
  /** Override the default startup example; false disables it for custom prompts. */
  startupSuggestion?: string | false;
  initialHistory?: readonly string[];
  inputWidth?: number;
  onEmptyHomeEnd?: (edge: 'start' | 'end') => void;
}
interface SearchState {
  query: string;
  /** Position in the newest-first list of matches. */
  selected: number;
  draft: PasteState;
  scope: PromptHistoryScope;
  entries: PromptHistoryEntry[];
}
function sessionHistory(client: CosmewClient): string[] {
  return (
    client
      .activeSession()
      ?.messages.filter(message => message.role === 'user' && !isSyntheticSystemNotification(message.content))
      .map(message => message.content) ?? []
  );
}

const pasteDecoder = new TextDecoder();

export function useComposer(options: ComposerOptions) {
  const {client, revision: reactiveRevision, status} = useClientState();
  const [vimEnabled, setVimEnabled] = createSignal(client.editorMode() === 'vim');
  onCleanup(client.subscribeEditorMode(() => setVimEnabled(client.editorMode() === 'vim')));
  const [keymapRevision, setKeymapRevision] = createSignal(0);
  onCleanup(keymapStore.subscribe(() => setKeymapRevision(n => n + 1)));

  let vim = createVimState();
  let insertUndo = false;
  const [shortcuts, setShortcuts] = createSignal(false);
  let shortcutsRef = false;
  const dismissShortcuts = () => {
    if (!shortcutsRef) return false;
    shortcutsRef = false;
    setShortcuts(false);
    return true;
  };
  const [tick, setTick] = createSignal(0);
  const rerender = () => setTick(n => n + 1);
  const [taskRevision, setTaskRevision] = createSignal(0);
  const refreshTasks = () => setTaskRevision(n => n + 1);
  /** Text removed by Ctrl+K/U/W/Alt+D, Ctrl+C and Esc Esc, newest first; Ctrl+Y pastes the newest, Alt+Y cycles. */
  let killRing: string[] = [];
  let yank: {start: number; length: number; index: number} | null = null;
  /** True while the previous command was a kill: the next kill joins the same ring entry (Emacs/readline). */
  let lastKill = false;
  /** Transient message right above the input's top rule (where the effort line sits). */
  const [slotNotice, setSlotNotice] = createSignal('');
  let slotTimer: ReturnType<typeof setTimeout> | undefined;
  let killAt: number | null = null;
  let exitDAt: number | null = null;
  let noticeTtl = 2500;
  /** Selected running agent of the footer (`← 1 agent · ↓ to manage`), or null when the input has focus. */
  const [footer, setFooter] = createSignal<number | null>(null);
  const [deletedHint, setDeletedHint] = createSignal(false);
  const [selectedImage, setSelectedImage] = createSignal<number | null>(null);
  let attaching = false;
  let undo: PasteState[] = [];
  let redo: PasteState[] = [];
  let stash: PasteState | null = null;
  let escapeAt: number | null = null;
  let exitAt: number | null = null;
  const [draft, setDraft] = createSignal<PasteState>(createPasteState(safeText(options.initialValue ?? '')));
  let draftRef = draft();
  const update = (next: PasteState) => {
    draftRef = next;
    setDraft(next);
  };
  createEffect(
    on(
      vimEnabled,
      () => {
        vim = createVimState();
        insertUndo = false;
        if (draftRef.selectionAnchor !== undefined) update({...draftRef, selectionAnchor: undefined});
        rerender();
      },
      {defer: true},
    ),
  );
  const history = useHistory(options.initialHistory ?? sessionHistory(client));
  let navigation: {index: number; draft: PasteState} | null = null;
  const [search, setSearch] = createSignal<SearchState | null>(null);
  let searchRef: SearchState | null = null;
  const [notice, setNotice] = createSignal('');
  const [exitKey, setExitKey] = createSignal<'Ctrl+C' | 'Ctrl+D'>();
  createEffect(() => {
    const current = notice();
    if (!current) return;
    const timer = setTimeout(() => {
      setNotice('');
      setExitKey(undefined);
    }, noticeTtl);
    onCleanup(() => clearTimeout(timer));
  });
  const [shellBusy, setShellBusy] = createSignal(false);
  let shellAbort: AbortController | null = null;
  let accepting = false;
  let acceptanceSequence = 0;
  let pendingInput: Promise<void> = Promise.resolve();
  let mounted = true;
  let sessionId = status().activeSessionId ?? undefined;
  let imagePasteGeneration = 0;
  const imagePasteOwner = () => {
    const {activeSessionId, activeAccount, activeModel} = client.status();
    return JSON.stringify([imagePasteGeneration, activeSessionId, activeAccount?.id, activeModel?.id]);
  };
  const ownsImagePaste = (owner: string) => {
    if (!mounted) return false;
    if (owner === imagePasteOwner()) return true;
    report('Image paste cancelled because the session changed.');
    return false;
  };
  const menu = useAutocomplete();
  const busy = createMemo(() => !!options.busy || shellBusy());
  // Refresh when the request ends. Editing or scrolling does not change the context already in use.
  const contextEstimate = createMemo(() => {
    reactiveRevision();
    busy();
    return client.context();
  });
  const remote = client as CosmewClient & Partial<Pick<RemoteCosmewClient, 'onSnapshotChanged'>>;
  if (remote.onSnapshotChanged)
    onCleanup(
      remote.onSnapshotChanged(fields => {
        if (fields.has('backgroundTasks') || fields.has('subagents')) refreshTasks();
      }),
    );
  onCleanup(() => {
    mounted = false;
    clearTimeout(slotTimer);
    shellAbort?.abort();
  });
  useClientEvents({
    background: event => {
      if (!remote.onSnapshotChanged && event.type !== 'task.updated') refreshTasks();
    },
    subagent: () => {
      if (!remote.onSnapshotChanged) refreshTasks();
    },
    reactive: event => {
      if (!remote.onSnapshotChanged && (event.kind === 'subagent.started' || event.kind === 'subagent.finished'))
        refreshTasks();
      // Session changes emit idle. Do not clone the full SDK session for token events.
      if (event.kind !== 'idle') return;
      const id = client.status().activeSessionId ?? undefined;
      if (id !== sessionId) {
        sessionId = id;
        imagePasteGeneration++;
        // Keep the draft when moving sessions, but never navigate a stale history index.
        history.setEntries(items => sessionHistory(client).reduce((all, text) => recordHistory(all, text), items));
        navigation = null;
      }
    },
  });
  /** Short footer message that disappears after `ms` (the default is the usual notice time). */
  const flashSlot = (message: string, ms = 2500) => {
    clearTimeout(slotTimer);
    setSlotNotice(message);
    slotTimer = setTimeout(() => setSlotNotice(''), ms);
  };
  const flash = (message: string, ms = 2500) => {
    noticeTtl = ms;
    if (mounted) {
      setExitKey(undefined);
      setNotice(message);
    }
  };
  const report = (message: string) => {
    flash(message);
    options.onNotice?.(message);
  };
  const context = createMemo(() => completionContext(draft().value, draft().cursor));
  const canComplete = createMemo(() => {
    tick();
    return !!context() && !search() && (!vimEnabled() || vim.mode === 'INSERT');
  });
  const completionActive = createMemo(() => {
    const ctx = context();
    return canComplete() && !menu.dismissed && !!ctx && (!ctx.midPrompt || !!ctx.query || menu.expanded);
  });
  const needsSkills = createMemo(() => {
    reactiveRevision();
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
    reactiveRevision();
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
      return isRemoteClient(client) && completionActive() && options.workspaceAccess && ctx?.prefix === '@'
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
        ctx.prefix === '@' && options.workspaceAccess
          ? isRemoteClient(client)
            ? (remoteFiles() ?? [])
            : client.listWorkspaceFiles(ctx.query)
          : [];
      return {
        items: getCompletions(ctx, completionSkills(), files, completionMcpPrompts()),
        error: ctx.prefix === '@' && !options.workspaceAccess ? 'Approve this folder to suggest workspace files.' : '',
      };
    } catch {
      return {items: [] as Completion[], error: 'Workspace suggestions unavailable from this SDK backend.'};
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
    tick();
    reactiveRevision();
    return !busy() &&
      !draft().value &&
      !search() &&
      !shortcuts() &&
      footer() === null &&
      status().messageCount === 0 &&
      (!vimEnabled() || vim.mode === 'INSERT') &&
      !client.imageAttachments().length
      ? (options.startupSuggestion ?? 'Explain this codebase') || undefined
      : undefined;
  });
  const acceptStartupSuggestion = () => {
    const suggestion = startupSuggestion();
    if (!suggestion || draftRef.value) return false;
    change(createPasteState(suggestion), false);
    return true;
  };
  const rememberUndo = (previous: PasteState, groupInsert: boolean) => {
    redo = [];
    if (groupInsert && insertUndo) return;
    undo.push(previous);
    if (undo.length > 100) undo.shift();
    insertUndo = groupInsert;
  };
  const change = (next: PasteState, showMenu = true, keepYank = false, keepKill = false, fromVim = false) => {
    if (!keepYank) yank = null;
    if (!keepKill) lastKill = false;
    const previous = draftRef;
    if (previous.value !== next.value || previous.pastes !== next.pastes) {
      rememberUndo(previous, vimEnabled() && vim.mode === 'INSERT');
    }
    if (vimEnabled() && !fromVim) {
      const reconciled = reconcileVim(vim, previous, next);
      if (reconciled.state !== vim) {
        vim = reconciled.state;
        rerender();
      }
      next = reconciled.draft;
    }
    escapeAt = null;
    if (previous.value !== next.value) setDeletedHint(false);
    update(next);
    navigation = null;
    menu.setSelected(null);
    menu.setExpanded(false);
    menu.setDismissed(!showMenu);
  };
  const paste = (text: string) => {
    if (searchRef) {
      searchQuery(searchRef.query + safeText(text.replace(/\r\n?/g, '\n')));
      return;
    }
    const current = draftRef;
    const selection = vimEnabled() ? vimSelection(vim, current) : undefined;
    if (selection) {
      vim = {...vim, mode: 'NORMAL', anchor: undefined, pending: undefined, count: 0};
      rerender();
    }
    change(
      insertPaste(selection ? {...current, selectionAnchor: selection[0], cursor: selection[1]} : current, text),
      false,
    );
  };
  const pasteDroppedImages = (text: string) => {
    const read = options.onReadDroppedImages;
    if (!read || busy() || attaching || searchRef || !looksLikeImageDrop(text)) {
      paste(text);
      return;
    }
    attaching = true;
    const owner = imagePasteOwner();
    void (async () => {
      let attached = 0;
      let remaining = text;
      let notice = '';
      try {
        const dropped = await read(text);
        if (!ownsImagePaste(owner)) return;
        if (dropped) {
          for (const image of dropped.images) {
            if (busy()) break;
            await client.attachImage(image);
            if (!ownsImagePaste(owner)) return;
            attached++;
            rerender();
          }
          if (attached && attached === dropped.images.length) remaining = dropped.remainingText;
          notice = dropped.rejected ?? '';
        }
      } catch (error) {
        if (!ownsImagePaste(owner)) return;
        const code = error instanceof FutrynError ? error.code : 'ERROR';
        notice = `Image drop failed [${code}]; pasted text kept.`;
      } finally {
        attaching = false;
      }
      if (remaining) paste(remaining);
      if (attached)
        notice = `Attached ${attached} ${attached === 1 ? 'image' : 'images'}.${notice ? ` ${notice}` : ''}`;
      if (notice) report(notice);
    })();
  };
  const searchEntries = () => searchRef?.entries ?? [];
  const matchesFor = (query: string) =>
    searchEntries()
      .map((e, i) => ({e, i}))
      .filter(({e}) => e.content.toLocaleLowerCase().includes(query.toLocaleLowerCase()))
      .map(({i}) => i);
  let historyRequest = 0;
  const loadSearch = (scope: PromptHistoryScope): PromptHistoryEntry[] => {
    const request = ++historyRequest;
    if (isRemoteClient(client)) {
      void callClient(client, 'promptHistory', {scope})
        .then(entries => {
          if (mounted && request === historyRequest && searchRef?.scope === scope)
            setSearchState({...searchRef, entries, selected: 0});
        })
        .catch(() => {
          if (mounted && request === historyRequest) report('Prompt history unavailable.');
        });
      return [];
    }
    try {
      return client.promptHistory({scope});
    } catch {
      return scope === 'session'
        ? history.entries
            .slice()
            .reverse()
            .map((content, i) => ({
              id: `local:${i}`,
              sessionId: status().activeSessionId ?? '',
              content,
              timestamp: '',
            }))
        : [];
    }
  };
  const setSearchState = (next: SearchState) => {
    searchRef = next;
    setSearch(next);
  };
  const searchQuery = (query: string) => {
    const current = searchRef;
    if (current) setSearchState({...current, query, selected: 0});
  };
  const searchMove = (step: number) => {
    const current = searchRef;
    if (!current) return;
    const count = matchesFor(current.query).length;
    setSearchState({...current, selected: Math.max(0, Math.min(count - 1, current.selected + step))});
  };
  const searchOpen = () => {
    menu.setDismissed(true);
    if (searchRef) searchMove(1);
    // The search starts from what is typed (first line), like the reference; Esc restores the draft.
    else {
      let scope: PromptHistoryScope = 'everywhere';
      try {
        if (!isRemoteClient(client)) client.promptHistory({scope});
      } catch {
        scope = 'session';
      }
      setSearchState({
        query: expandPastes(draftRef).split('\n')[0] ?? '',
        selected: 0,
        draft: draftRef,
        scope,
        entries: loadSearch(scope),
      });
    }
  };
  const closeSearch = (restore: boolean) => {
    if (restore && searchRef) update(searchRef.draft);
    searchRef = null;
    setSearch(null);
    menu.setDismissed(true);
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
  const acceptCompletion = (item: Completion) => change(complete(draftRef, item), false);
  const accepted = (snapshot: PasteState, content: string) => {
    if (!mounted) return;
    acceptanceSequence++;
    history.record(content);
    undo = [];
    redo = [];
    insertUndo = false;
    if (vimEnabled())
      vim = {
        ...createVimState(),
        mode: vim.mode,
        register: vim.register,
        find: vim.find,
      };
    setNotice('');
    if (draftRef === snapshot) update(createPasteState());
  };
  const submitInternal = async (override?: string) => {
    const snapshot = draftRef;
    const expanded = override ?? expandPastes(snapshot);
    const content = expanded.trim();
    // The quick-note prefix must be visible in the draft, and the note must fit on one logical line.
    const quickMemory = (override ?? snapshot.value).trimStart().startsWith('#') && !/[\r\n]/.test(expanded);
    if (attaching) {
      report('Image paste is still being prepared; draft kept.');
      return;
    }
    if (!content && !client.imageAttachments().length) return;
    const slashCommand = isSlashCommandInput(content);
    if (client.imageAttachments().length && (busy() || content.startsWith('!') || slashCommand || quickMemory)) {
      report('Images need an idle chat message; draft kept.');
      return;
    }
    if (slashCommand && !client.isSkillCommand(content)) {
      if (!options.onCommand) {
        report('Slash command routing is not connected; draft kept.');
        return;
      }
      if (accepting) return;
      accepting = true;
      menu.setDismissed(true);
      try {
        if ((await options.onCommand(content)) !== false) accepted(snapshot, content);
      } catch {
        report('Command failed; draft kept.');
      } finally {
        accepting = false;
      }
      return;
    }
    if (busy()) {
      if (content.startsWith('!') || quickMemory) {
        report('Shell and memory input cannot steer; draft kept. Wait or press Esc.');
        return;
      }
      try {
        if (accepting) return;
        accepting = true;
        const outcome = await callClient(client, 'submitWhileBusy', content);
        if (outcome.disposition === 'rejected') {
          report(`Input not accepted (${outcome.reason}); draft kept.`);
          return;
        }
        accepted(snapshot, content);
        rerender();
        report(
          outcome.disposition === 'steered' ? 'Steering accepted.' : `Queued for next turn (${outcome.position}).`,
        );
      } catch {
        report('Steering was not accepted; draft kept.');
      } finally {
        accepting = false;
      }
      return;
    }
    if (accepting) return;
    accepting = true;
    try {
      if (content.startsWith('!')) {
        const command = content.slice(1).trim();
        if (!command) {
          report('Shell mode: type a command after !.');
          return;
        }
        if (!options.workspaceAccess || !client.toolsEnabled()) {
          report('Shell mode needs folder consent and workspace tools; draft kept.');
          return;
        }
        const abort = new AbortController();
        shellAbort = abort;
        setShellBusy(true);
        const callId = options.onShellStart?.(command);
        const result = await client.runShellCommand(command, {
          signal: abort.signal,
          onOutput: options.onShellOutput,
          callId: callId || undefined,
        });
        // A denied/failed command remains visible and is never reported as successful.
        if (mounted) options.onShellResult?.(result);
        if (result.status === 'ok') accepted(snapshot, content);
        setNotice(
          result.status === 'ok' && options.onShellResult
            ? ''
            : `Shell ${result.status}${result.code ? ` [${result.code}]` : ''}${result.sessionId ? ` · running session ${result.sessionId}` : ''}.`,
        );
      } else if (quickMemory) {
        const memory = content.slice(1).trim();
        if (!memory) {
          report('Memory mode: type a note after #.');
          return;
        }
        if (!options.onRemember) {
          report('Quick memory: Not implemented by the public SDK (write API missing); draft kept.');
          return;
        }
        if ((await options.onRemember(memory)) !== false) accepted(snapshot, content);
      } else if ((await options.onSubmit(content)) !== false) accepted(snapshot, content);
    } catch (error) {
      const code = error instanceof FutrynError ? error.code : 'ERROR';
      if (content.startsWith('!')) options.onShellError?.(code);
      report(`Input failed [${code}]; draft kept.`);
    } finally {
      accepting = false;
      shellAbort = null;
      if (mounted) setShellBusy(false);
    }
  };
  const submit = (override?: string) => {
    const task = submitInternal(override);
    pendingInput = task;
    return task;
  };
  const shutdown = async () => {
    shellAbort?.abort();
    await pendingInput;
  };
  const enter = () => {
    if (dismissShortcuts()) return;
    if (searchRef) {
      const found = matchesFor(searchRef.query)[searchRef.selected];
      if (found === undefined) closeSearch(true);
      else {
        const text = searchEntries()[found]!.content;
        searchRef = null;
        setSearch(null);
        change(createPasteState(text), false);
      }
      return;
    }
    const current = draftRef;
    if (current.value.slice(0, current.cursor).endsWith('\\')) {
      change(replaceRange(current, current.cursor - 1, current.cursor, '\n'), false);
      return;
    }
    const chosen = items()[selected()];
    const ctx = context();
    if (chosen && ctx && (ctx.prefix !== '/' || ctx.midPrompt)) {
      acceptCompletion(chosen);
      return;
    }
    if (chosen && ctx?.prefix === '/') {
      const typed = expandPastes(current);
      const parsed = parseSlashCommand(typed);
      // Preserve exact aliases and existing arguments unless the user chose a different command.
      if (chosen.kind === 'command' && parsed.definition?.command === chosen.label) void submit(typed);
      else void submit(expandPastes(complete(current, chosen)));
      return;
    }
    void submit();
  };
  const queued = () => {
    tick();
    reactiveRevision();
    return client
      .queuedInput()
      .map(input => input.content)
      .filter(content => !isSyntheticSystemNotification(content));
  };
  const navigate = (direction: -1 | 1, historyOnly = false) => {
    const current = draftRef;
    // Multi-line input: the caret moves between lines first; history starts at the first/last line.
    const vertical = historyOnly ? null : verticalMove(current, direction, options.inputWidth ?? 74);
    if (vertical) {
      update(vimEnabled() ? reconcileVim(vim, current, vertical).draft : vertical);
      return;
    }
    const waiting = queued();
    if (direction < 0 && waiting.length) {
      void (async () => {
        try {
          // The store checks eligibility and removes only unclaimed text in the same transaction.
          // With an empty draft a sole shell can also be reclaimed, retaining its ! mode prefix.
          const entries = await callClient(client, 'retractQueuedEntries', {
            includeShell: !current.value,
            shellOnlyWhenAlone: true,
          });
          if (!mounted) return;
          const reclaimed = entries
            .map(e => e.content)
            .filter(content => !isSyntheticSystemNotification(content))
            .join('\n');
          if (reclaimed)
            change(createPasteState([reclaimed, expandPastes(draftRef)].filter(Boolean).join('\n')), false);
          else {
            if (waiting.some(text => text.startsWith('!')))
              report('Queued shell commands stay queued while other input is present.');
            rerender();
          }
        } catch {
          report('Queued input could not be retracted; draft kept.');
        }
      })();
      return;
    }
    const entries = history.entries;
    if (!entries.length) return;
    const nav = navigation ?? {index: entries.length, draft: current};
    const index = Math.max(0, Math.min(entries.length, nav.index + direction));
    navigation = index === entries.length ? null : {...nav, index};
    const next = index === entries.length ? nav.draft : createPasteState(entries[index]!);
    vim = {...vim, column: undefined};
    update(vimEnabled() ? reconcileVim(vim, current, next).draft : next);
    menu.setDismissed(true);
  };
  const pushKill = (text: string, backward = false) => {
    if (!text) return;
    const [top, ...rest] = killRing;
    killRing =
      lastKill && top !== undefined ? [backward ? text + top : top + text, ...rest] : [text, ...killRing].slice(0, 10);
  };
  const kill = (action: EditAction) => {
    const current = draftRef;
    const span = editSpan(current, action);
    if (!span) return;
    pushKill(spanText(current, span[0], span[1]), action !== 'killEnd' && action !== 'killWordForward');
    change(replaceRange(current, span[0], span[1], ''), false, false, true);
    lastKill = true;
    // Killing a line part (Ctrl+U / Ctrl+K) offers Ctrl+Y in the slot, like clearing the input does.
    if (action === 'killStart' || action === 'killEnd') setDeletedHint(true);
  };
  const yankText = () => {
    const current = draftRef;
    const text = killRing[0];
    if (!text) return;
    const start = Math.min(current.cursor, current.selectionAnchor ?? current.cursor);
    change(insertText(current, text), false, true);
    yank = {start, length: text.length, index: 0};
  };
  const yankPop = () => {
    const current = draftRef;
    const last = yank;
    const ring = killRing;
    if (!last || ring.length < 2 || current.cursor !== last.start + last.length) return;
    const index = (last.index + 1) % ring.length;
    change(replaceRange(current, last.start, last.start + last.length, ring[index]!), false, true);
    yank = {start: last.start, length: ring[index]!.length, index};
  };
  const nowMs = () => Date.now();
  const undoEdit = (forward = false) => {
    const source = forward ? redo : undo;
    const destination = forward ? undo : redo;
    const previous = source.pop();
    if (!previous) return false;
    const current = draftRef;
    destination.push(current);
    insertUndo = false;
    if (vimEnabled()) vim = {...vim, insert: undefined, column: undefined};
    update(vimEnabled() ? reconcileVim(vim, current, previous).draft : previous);
    navigation = null;
    menu.setDismissed(true);
    return true;
  };
  const stashPrompt = () => {
    const current = draftRef;
    if (current.value) {
      if (stash) {
        report('A prompt is already stashed; restore it from an empty input first.');
        return;
      }
      stash = current;
      change(createPasteState(), false);
      report('Prompt stashed. Press Ctrl+S on empty input to restore.');
    } else if (stash) {
      change(stash, false);
      stash = null;
      report('Prompt restored.');
    }
  };
  const bridge = (handler: (() => void) | undefined, feature: string) => {
    if (handler) handler();
    else report(`Not implemented: ${feature}.`);
  };
  /** Ctrl+X Ctrl+K: stop every running background subagent; the first press asks, a second within 3 s stops them. */
  const killAgents = () => {
    const running = client.subagents().filter(agent => agent.status === 'running' && agent.background);
    if (!running.length) {
      flash('No background agents are running.');
      return;
    }
    const now = nowMs();
    if (killAt === null || now - killAt > 3000) {
      killAt = now;
      flashSlot('Press ctrl+x ctrl+k again to stop background agents', 3000);
      return;
    }
    killAt = null;
    void (async () => {
      let stopped = 0;
      try {
        for (const agent of running) if (await callClient(client, 'stopSubagent', agent.id)) stopped++;
        report(`Stopped ${stopped} background agent${stopped === 1 ? '' : 's'}.`);
      } catch {
        report('Not implemented: this backend cannot stop subagents.');
      }
    })();
  };
  /** Ctrl+Enter / Ctrl+X Ctrl+S: send what is queued plus the draft now (the turn is interrupted by the host). */
  const sendNow = () => {
    const current = draftRef;
    const hasDraft = !!current.value.trim() || client.imageAttachments().length > 0;
    if (!busy() && hasDraft) {
      void submit();
      return;
    }
    if (!options.onSendQueuedNow) {
      report('Not implemented: sending queued messages now needs a host bridge.');
      return;
    }
    if (hasDraft) {
      const before = acceptanceSequence;
      void submit().then(() => {
        if (acceptanceSequence > before) options.onSendQueuedNow?.();
      });
    } else options.onSendQueuedNow();
  };
  const cycleEffort = (up: boolean) => {
    const currentStatus = status();
    const efforts =
      currentStatus.activeModel?.reasoningEfforts ?? currentStatus.activeModel?.reasoningOptions?.efforts ?? [];
    if (!efforts.length) return false;
    const at = efforts.indexOf(currentStatus.reasoningEffort ?? '');
    const next = Math.max(0, Math.min(efforts.length - 1, at + (up ? 1 : -1)));
    try {
      void callClient(client, 'setReasoningEffort', efforts[next]!).catch(() =>
        report('Effort change rejected; current effort kept.'),
      );
    } catch {
      report('Effort change rejected; current effort kept.');
    }
    return true;
  };
  let lastNonNoneEffort: string | undefined;
  const toggleThinking = async () => {
    const currentStatus = status();
    const model = currentStatus.activeModel;
    const efforts = model?.reasoningEfforts ?? model?.reasoningOptions?.efforts ?? [];
    if (!efforts.length) {
      flashSlot('Active model does not advertise reasoning effort controls.');
      return;
    }

    const current = currentStatus.reasoningEffort;
    let target: string | undefined;
    if (efforts.includes('none')) {
      if (current && current !== 'none') {
        lastNonNoneEffort = current;
        target = 'none';
      } else {
        target =
          [lastNonNoneEffort, model?.defaultReasoningEffort, 'medium'].find(
            effort => effort && effort !== 'none' && efforts.includes(effort),
          ) ?? efforts.find(effort => effort !== 'none');
      }
    } else {
      const at = efforts.indexOf(current ?? '');
      target = efforts[(at + 1) % efforts.length]!;
    }
    if (!target) {
      flashSlot('Active model has no toggleable reasoning effort levels.');
      return;
    }

    try {
      await callClient(client, 'setReasoningEffort', target);
      if (mounted) flashSlot(`Reasoning effort: ${target}`);
    } catch {
      report('Effort change rejected; current effort kept.');
    }
  };
  const toggleFastMode = async () => {
    if (busy()) {
      flashSlot('Wait for the active turn before toggling fast mode.');
      return;
    }
    const currentStatus = status();
    const next = !currentStatus.fastMode;
    if (next && !currentStatus.fastModeSupported) {
      flashSlot('Fast mode is not supported for the active model.');
      return;
    }
    try {
      await callClient(client, 'setFastMode', next);
      if (mounted) flashSlot(next ? 'Fast mode on (⚡ ~2× speed & usage)' : 'Fast mode off');
    } catch (error) {
      report(
        error instanceof FutrynError && error.code === 'UNSUPPORTED'
          ? 'Fast mode is not supported for the active model.'
          : 'Fast mode change rejected.',
      );
    }
  };
  const taskSession = createMemo(() => status().activeSessionId);
  const taskToolsEnabled = createMemo(() => status().toolsEnabled);
  const activeTasks = createMemo(
    () => {
      taskRevision();
      taskSession();
      taskToolsEnabled();
      return sessionTasks(client, {runningOnly: true});
    },
    [],
    {
      // Output chunks can change the remote task snapshot without changing any composer row.
      equals: (previous, next) =>
        previous.length === next.length &&
        previous.every((task, index) => {
          const updated = next[index]!;
          return task.id === updated.id && task.kind === updated.kind && task.description === updated.description;
        }),
    },
  );
  const runningTasks = () => activeTasks();
  const runningAgents = runningTasks;
  const footerAgent = () => {
    const list = runningAgents();
    const at = footer();
    return at === null || !list.length ? undefined : list[Math.min(at, list.length - 1)];
  };
  /** Footer keys apply only while an agent is selected; otherwise the key falls through to the input. */
  const inFooter = (fn: () => void) => () => {
    if (footer() === null || searchRef) return false;
    if (!runningAgents().length) {
      setFooter(null);
      return false;
    }
    fn();
  };
  const moveFooter = (step: number) => {
    const count = runningAgents().length;
    setFooter(at => ((((at ?? 0) + step) % count) + count) % count);
  };
  const openFooter = () => {
    const selectedTask = footerAgent();
    const handler = selectedTask?.kind === 'shell' ? options.onOpenBackgroundTasks : options.onOpenAgents;
    bridge(handler ? () => handler(selectedTask?.id) : undefined, 'task panel is not connected');
  };
  /** Every composer binding first closes the `?` table and is ignored while the history search owns the keys. */
  const guarded = (fn: (stroke: Keystroke) => void) => (stroke: Keystroke) => {
    if (dismissShortcuts() || searchRef) return;
    fn(stroke);
  };
  const acceptSearch = () => {
    const current = searchRef;
    if (!current) return false;
    const found = matchesFor(current.query)[current.selected];
    if (found === undefined) closeSearch(true);
    else {
      const text = searchEntries()[found]!.content;
      searchRef = null;
      setSearch(null);
      change(createPasteState(text), false);
    }
  };
  const searching =
    <T extends unknown[]>(fn: (...args: T) => void) =>
    (...args: T) => {
      if (!searchRef) return false;
      fn(...args);
    };
  const listing = (fn: () => void) => () => {
    if (!items().length || searchRef) return false;
    fn();
  };
  const applyVim = (token: string) => {
    if (!vimEnabled() || searchRef || footer() !== null) return false;
    if (dismissShortcuts()) return true;
    const current = draftRef;
    const before = vim;
    if (before.mode === 'INSERT' && token !== 'escape' && token !== 'enter') return false;
    const result = stepVim(before, current, token, options.inputWidth);
    vim = result.state;
    if (result.state.mode !== 'INSERT' || before.mode !== 'INSERT') insertUndo = false;
    if (result.draft !== current) change(result.draft, false, false, false, true);
    if (result.state !== before) rerender();
    if (token === 'escape') {
      setSelectedImage(null);
      menu.setDismissed(true);
    }
    switch (result.effect) {
      case 'submit':
        void enter();
        break;
      case 'undo':
        undoEdit();
        break;
      case 'redo':
        if (!undoEdit(true)) searchOpen();
        break;
      case 'history':
        searchOpen();
        break;
      case 'older':
        navigate(-1, true);
        break;
      case 'newer':
        if (!current.value && !navigation && runningAgents().length) setFooter(0);
        else navigate(1, true);
        break;
      case 'help':
        shortcutsRef = true;
        setShortcuts(true);
        break;
    }
    return true;
  };
  /** Everything no binding wants: typing, cursor keys and the readline-style editing keys. Returns true when consumed. */
  const onKey = (text: string, key: Key): boolean => {
    if (key.eventType === 'release') return true;
    if (shortcutsRef) {
      dismissShortcuts();
      return true;
    }
    const current = draftRef;
    if (searchRef) {
      if (key.backspace || key.delete) searchQuery(edit(createPasteState(searchRef.query), 'backspace').value);
      else if (!key.ctrl && !key.meta && !key.escape && !key.return && !key.tab && text)
        searchQuery(searchRef.query + safeText(text));
      return true;
    }
    const imgIndex = selectedImage();
    if (imgIndex !== null) {
      const images = client.imageAttachments();
      if (key.leftArrow || key.rightArrow)
        setSelectedImage(at => Math.max(0, Math.min(images.length - 1, (at ?? 0) + (key.leftArrow ? -1 : 1))));
      else if (key.backspace || key.delete) {
        const image = images[imgIndex];
        if (image)
          void callClient(client, 'removeImageAttachment', image.id)
            .then(() => rerender())
            .catch(() => report('Image could not be removed.'));
        setSelectedImage(images.length > 1 ? Math.min(imgIndex, images.length - 2) : null);
        rerender();
      } else {
        setSelectedImage(null);
        if (key.escape || key.downArrow) return true;
      }
      if (key.leftArrow || key.rightArrow || key.backspace || key.delete) return true;
    }
    if (!key.ctrl && !key.meta && key.leftArrow && current.cursor === 0 && client.imageAttachments().length) {
      setSelectedImage(client.imageAttachments().length - 1);
      return true;
    }
    if (key.super || key.hyper) return true;
    if (vimEnabled() && vim.mode !== 'INSERT' && footer() === null && !key.ctrl && !key.meta) {
      // The router has already tried remappable commands. Only character arguments
      // and coalesced text that cannot represent a single key reach this fallback.
      const pending = vim.pending?.kind;
      if (pending === 'replace' || pending === 'find') applyVim(safeText(text));
      else if (text && !key.shift && !key.return && !key.escape && !key.tab && [...text].length > 1) paste(text);
      else if (vim.pending || vim.count) applyVim('');
      return true;
    }

    if (!vimEnabled() && !key.ctrl && !key.meta && text === '?' && !current.value) {
      shortcutsRef = true;
      setShortcuts(true);
      return true;
    }
    if (key.escape || key.return || key.tab) return true;
    if (key.shift && (key.upArrow || key.downArrow) && !key.ctrl && !key.meta) {
      if (cycleEffort(key.upArrow)) return true;
      // A model without effort levels: Shift+↑/↓ extends the selection by a line.
      const vertical = verticalMove(current, key.upArrow ? -1 : 1, options.inputWidth ?? 74);
      const target = vertical ? vertical.cursor : key.upArrow ? 0 : current.value.length;
      change(moveTo(current, target, true), false);
      return true;
    }
    if (key.meta || key.ctrl) {
      const letter = text.toLowerCase();
      if (key.backspace || (key.meta && key.delete)) kill('deleteWordBack');
      else if (key.leftArrow || key.rightArrow || (key.meta && (letter === 'b' || letter === 'f'))) {
        const left = key.leftArrow || letter === 'b';
        const cursor = left ? wordLeft(current.value, current.cursor) : wordRight(current.value, current.cursor);
        change(moveTo(current, cursor, key.shift), false);
      } else if (key.meta && letter === 'd') kill('killWordForward');
      else if (key.meta && letter === 'y') yankPop();
      else if (key.ctrl && letter === 'y') yankText();
      else if (key.ctrl && letter === 'a') change(edit(current, 'start'), false);
      else if (key.ctrl && letter === 'e') change(edit(current, 'end'), false);
      else if (key.ctrl && letter === 'k') kill('killEnd');
      else if (key.ctrl && letter === 'u') kill('killStart');
      else if (key.ctrl && letter === 'w') kill('killWord');
      return true;
    }
    if (key.leftArrow || key.rightArrow) {
      if (key.rightArrow && !key.shift && acceptStartupSuggestion()) return true;
      const next = moveCursor(current, key.leftArrow ? -1 : 1, key.shift);
      const cursorInsideWord = /^\S/.test(next.value.slice(next.cursor));
      change(next, !key.shift && cursorInsideWord);
    } else if (key.home || key.end) {
      if (key.shift) change(moveTo(current, lineEdge(current, key.home ? 'start' : 'end'), true), false);
      else if (!current.value) options.onEmptyHomeEnd?.(key.home ? 'start' : 'end');
      else change(edit(current, key.home ? 'start' : 'end'), false);
    } else if (key.upArrow || key.downArrow || key.pageUp || key.pageDown) return true;
    else if (key.backspace || key.delete) change(edit(current, key.backspace ? 'backspace' : 'delete'));
    else if (text) {
      if (text.length > 1 && /[\r\n]/.test(text)) paste(text);
      else {
        const next = insertText(current, safeText(text));
        const code = text === ':' ? emojiShortcode(next.value, next.cursor) : undefined;
        change(code ? replaceRange(next, code.from, next.cursor, code.emoji) : next);
      }
    }
    return true;
  };
  const closeFooter = inFooter(() => {
    const agent = footerAgent();
    if (!agent) return;
    try {
      const stopping = agent.foreground
        ? callClient(client, 'stopSubagent', agent.id)
        : client.stopBackgroundTask(agent.id);
      void stopping
        .then(stopped => {
          report(stopped ? 'Stopping task…' : 'Task is not running.');
        })
        .catch(() => report('Task could not be stopped.'));
    } catch {
      report('Not implemented: this backend cannot stop subagents.');
    }
  });
  const modalBindings = Object.fromEntries(
    VIM_COMMANDS.map(({token}) => [
      `vim:${token === ' ' ? 'space' : token}`,
      (stroke: Keystroke) => {
        // Find/replace consume the actual character even if that key has a remap.
        const pending = vim.pending?.kind;
        if (
          (pending === 'replace' || pending === 'find') &&
          !stroke.ctrl &&
          !stroke.alt &&
          !stroke.super &&
          stroke.key !== 'escape' &&
          stroke.key !== 'enter'
        ) {
          const char = stroke.key === 'space' ? ' ' : stroke.shift ? stroke.key.toUpperCase() : stroke.key;
          return applyVim(isPrintable(stroke) ? char : '');
        }
        return applyVim(token);
      },
    ]),
  );
  const insertBindings = {'vim:escape': modalBindings['vim:escape']!, 'vim:enter': modalBindings['vim:enter']!};
  createKeybindings(
    {
      Global: {
        'history:search': () => {
          if (!dismissShortcuts()) searchOpen();
        },
        'app:toggleTodos': guarded(() => bridge(options.onToggleTasks, 'task visibility is not connected')),
      },
      get Vim() {
        if (!vimEnabled()) return undefined;
        return vim.mode === 'INSERT' ? insertBindings : modalBindings;
      },
      Chat: {
        'chat:submit': guarded(() => enter()),
        'chat:queueSubmit': guarded(() => void submit()),
        'chat:sendNow': guarded(sendNow),
        'chat:newline': guarded(() => change(insertText(draftRef, '\n'), false)),
        'chat:modelPicker': guarded(() => {
          if (options.onCommand) {
            void (async () => {
              try {
                await options.onCommand!('/model');
              } catch {
                report('Model picker failed; draft kept.');
              }
            })();
          } else report('Not implemented: model picker is not connected.');
        }),
        'chat:fastMode': guarded(() => void toggleFastMode()),
        'chat:thinkingToggle': guarded(() => void toggleThinking()),
        'chat:clearInput': guarded(() => bridge(options.onRedraw, 'screen redraw bridge')),
        'chat:undo': guarded(() => undoEdit()),
        'chat:externalEditor': guarded(() => bridge(options.onEditor, '$EDITOR bridge')),
        'chat:stash': guarded(stashPrompt),
        'chat:imagePaste': guarded(() => {
          if (!options.onPasteImage && !options.onReadClipboardImage) {
            flashSlot('Not implemented: image clipboard is unavailable on this host');
            return;
          }
          if (attaching) return;
          if (busy()) {
            report('Wait for the active turn before attaching an image.');
            return;
          }
          attaching = true;
          const owner = imagePasteOwner();
          void (async () => {
            try {
              const image = options.onReadClipboardImage ? await options.onReadClipboardImage() : undefined;
              if (!options.onReadClipboardImage) options.onPasteImage?.();
              if (image) {
                if (!ownsImagePaste(owner)) return;
                await client.attachImage(image);
                rerender();
              }
            } catch (error) {
              report(`Image paste failed [${error instanceof FutrynError ? error.code : 'ERROR'}]; draft kept.`);
            } finally {
              attaching = false;
            }
          })();
        }),
        'chat:suspend': guarded(() => bridge(options.onSuspend, 'terminal suspend bridge')),
        'chat:killAgents': guarded(killAgents),
        'task:background': guarded(() => {
          try {
            if (options.onBackgroundTask) options.onBackgroundTask();
            else
              report(
                client.backgroundCurrentTask()
                  ? 'Task moved to background.'
                  : 'No foreground task can be moved to background.',
              );
          } catch {
            report('Task could not be moved to background.');
          }
        }),
        'history:previous': guarded(() => navigate(-1)),
        'history:next': guarded(() => {
          // Down on an empty input with nothing to scroll to moves focus to the footer's agent entry.
          if (!draftRef.value && !navigation && runningAgents().length) setFooter(0);
          else navigate(1);
        }),
      },
      Footer: {
        'footer:next': inFooter(() => moveFooter(1)),
        'footer:previous': inFooter(() => moveFooter(-1)),
        'footer:up': inFooter(() => setFooter(null)),
        'footer:clearSelection': inFooter(() => setFooter(null)),
        'footer:down': inFooter(openFooter),
        'footer:open': inFooter(openFooter),
        'footer:close': closeFooter,
        'footer:stop': closeFooter,
      },
      Autocomplete: {
        'autocomplete:accept': () => {
          if (dismissShortcuts()) return true;
          if (searchRef) return false;
          const ctx = context();
          if (canComplete() && ctx?.midPrompt && !ctx.query && (!menu.expanded || menu.dismissed)) {
            menu.setDismissed(false);
            menu.setExpanded(true);
            return true;
          }
          const list = items();
          const item = list[selected()] ?? list[0];
          if (!item) return acceptStartupSuggestion();
          acceptCompletion(item);
          return true;
        },
        'autocomplete:dismiss': () => {
          if (!completionActive() || searchRef) return false;
          menu.setDismissed(true);
          return true;
        },
        'autocomplete:previous': listing(() => {
          const list = items();
          const current = selected();
          menu.setSelected(current <= 0 ? list.length - 1 : current - 1);
        }),
        'autocomplete:next': listing(() => {
          const list = items();
          menu.setSelected((selected() + 1) % list.length);
        }),
      },
      HistorySearch: {
        'historySearch:previous': searching(() => searchMove(1)),
        'historySearch:next': searching(() => searchMove(-1)),
        'historySearch:accept': searching(acceptSearch),
        'historySearch:cancel': searching(() => closeSearch(true)),
        'historySearch:scope': searching(() => {
          const current = searchRef;
          if (!current) return;
          const scopes: PromptHistoryScope[] = ['session', 'project', 'everywhere'];
          const scope = scopes[(scopes.indexOf(current.scope) + 1) % scopes.length]!;
          setSearchState({...current, scope, entries: loadSearch(scope), selected: 0});
          setNotice('');
        }),
      },
    },
    {isActive: () => options.isActive !== false, onKey},
  );
  // OpenTUI separates bracketed paste from keystrokes. Respect the input scope.
  const pasteEnabled = useInputEnabled();
  usePaste(event => {
    if (!pasteEnabled() || event.defaultPrevented || event.propagationStopped) return;
    if (options.isActive === false && !options.onPasteFocus?.()) return;
    event.preventDefault();
    event.stopPropagation();
    pasteDroppedImages(pasteDecoder.decode(event.bytes));
  });
  const remember = (state: PasteState) => {
    pushKill(expandPastes(state));
  };
  /** Wire to Shell.onInterrupt; Shell is the sole owner of Esc. */
  const interrupt = () => {
    if (dismissShortcuts()) return true;
    if (applyVim('escape')) return true;
    if (selectedImage() !== null) {
      setSelectedImage(null);
      return true;
    }
    if (shellAbort) {
      shellAbort.abort();
      return true;
    }
    if (busy()) return false; // Host owns the active generation AbortController.
    if (searchRef) {
      closeSearch(true);
      return true;
    }
    if (items().length) {
      menu.setDismissed(true);
      return true;
    }
    const now = Date.now();
    if (escapeAt !== null && now - escapeAt < 1500) {
      escapeAt = null;
      if (draftRef.value) {
        // The cleared draft goes to the history (Up brings it back) and to the kill ring (Ctrl+Y).
        history.record(expandPastes(draftRef));
        remember(draftRef);
        change(createPasteState(), false);
        setNotice('');
        setDeletedHint(true);
      } else if (options.onRewind) options.onRewind();
      else report('Not implemented: conversation rewind is not connected.');
    } else {
      escapeAt = now;
      flash('Esc again to clear', 1500);
    }
    return true;
  };
  const expandedContent = createMemo(() => expandPastes(draft()));
  const shortcutColumns = createMemo(() => {
    keymapRevision();
    return footerShortcutColumns(
      !!status().activeModel?.reasoningEfforts?.length,
      options.transcriptItems,
      vimEnabled(),
    );
  });
  return {
    get status() {
      return status();
    },
    get context() {
      return contextEstimate();
    },
    get shortcuts() {
      return shortcuts();
    },
    get vimMode() {
      tick();
      return vimEnabled() ? vim.mode : undefined;
    },
    get vimRange() {
      tick();
      return vimEnabled() ? vimSelection(vim, draft()) : undefined;
    },
    get shortcutColumns() {
      return shortcutColumns();
    },
    /** Shell must call this before exit; its startup/teardown lifecycle stays authoritative. */
    confirmExit: () => {
      dismissShortcuts();
      if (searchRef) {
        closeSearch(true);
        return false;
      }
      if (draftRef.value) {
        // Ctrl+C on text clears it (Ctrl+Y brings it back); it does not arm the exit.
        remember(draftRef);
        change(createPasteState(), false);
        setNotice('');
        setDeletedHint(true);
        exitAt = null;
        return false;
      }
      const now = Date.now();
      if (exitAt !== null && now - exitAt < 800) {
        exitAt = null;
        return true;
      }
      exitAt = now;
      flash('Ctrl+C again to exit', 800);
      setExitKey('Ctrl+C');
      return false;
    },
    /**
     * Ctrl+D: with text it deletes the character after the cursor; on an empty input the first press shows a hint and a
     * second one within 800 ms returns true (the shell then exits).
     */
    pressEof: () => {
      dismissShortcuts();
      const current = draftRef;
      if (current.value) {
        exitDAt = null;
        change(edit(current, 'delete'));
        return false;
      }
      const now = nowMs();
      if (exitDAt !== null && now - exitDAt < 800) {
        exitDAt = null;
        return true;
      }
      exitDAt = now;
      flash('Ctrl+D again to exit', 800);
      setExitKey('Ctrl+D');
      return false;
    },
    flash,
    /** Right-aligned hint above the input: set after Ctrl+C / Esc Esc removed text. */
    get pasteDeletedHint() {
      return deletedHint();
    },
    /** Messages waiting behind the running turn, oldest first. */
    get queued() {
      return queued();
    },
    get tasks() {
      return runningTasks();
    },
    get selectedTask() {
      return footerAgent()?.id;
    },
    get agents() {
      return runningTasks().filter(task => task.kind === 'agent').length;
    },
    get backgroundShells() {
      return activeTasks().filter(task => task.kind === 'shell').length + (options.backgroundShells ?? 0);
    },
    get images() {
      tick();
      reactiveRevision();
      return client.imageAttachments();
    },
    get selectedImage() {
      return selectedImage();
    },
    get draft() {
      return draft();
    },
    setDraft: change,
    get content() {
      return expandedContent();
    },
    get history() {
      return history.entries;
    },
    get search() {
      return search();
    },
    get slotNotice() {
      return slotNotice();
    },
    get exitKey() {
      return notice() ? exitKey() : undefined;
    },
    get toast() {
      return notice();
    },
    get notice() {
      const at = footer();
      const agent = footerAgent();
      return at !== null && agent
        ? `${agent.kind} ${Math.min(at, runningAgents().length - 1) + 1}/${runningAgents().length} · enter to open · x to stop · esc to leave`
        : notice();
    },
    get busy() {
      return busy();
    },
    get items() {
      return items();
    },
    get selected() {
      return selected();
    },
    get completionRunsCommand() {
      const ctx = context();
      return completionActive() && ctx?.prefix === '/' && !ctx.midPrompt;
    },
    get completionError() {
      const data = completionData();
      const ctx = context();
      return (
        data.error ||
        (completionActive() && ctx?.prefix === '/' && !ctx.midPrompt && !ctx.previousSkills && !data.items.length
          ? `No commands match "/${safeText(ctx.query).slice(0, 80)}"`
          : '')
      );
    },
    get startupSuggestion() {
      return startupSuggestion();
    },
    get workspaceAccess() {
      return !!options.workspaceAccess;
    },
    submit,
    paste,
    interrupt,
    shutdown,
  };
}
export type ComposerController = ReturnType<typeof useComposer>;
