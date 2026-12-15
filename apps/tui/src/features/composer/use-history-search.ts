import {createMemo, createSignal} from 'solid-js';
import {isSyntheticSystemNotification} from '@cosmew/contracts';
import type {PromptHistoryEntry, PromptHistoryScope} from '@cosmew/sdk';
import {useTranslateText} from '../../contexts/ui-language';
import {callClient, isRemoteClient} from '../../platform/client-call';
import type {CosmewClient} from '../../contexts/client';
import {edit, verticalMove} from './logic';
import type {Key} from '../../platform/input/opentui-key';
import {safeText} from '../../ui/primitives/text-line';
import {recordHistory, useHistory} from '../history/main';
import {createPasteState, expandPastes, insertPaste, replaceRange, type PasteState} from '../paste/main';

export interface SearchState {
  query: string;
  /** Position in the newest-first list of matches. */
  selected: number;
  draft: PasteState;
  scope: PromptHistoryScope;
  entries: PromptHistoryEntry[];
}

export function sessionHistory(client: CosmewClient): string[] {
  return (
    client
      .activeSession()
      ?.messages.filter(message => message.role === 'user' && !isSyntheticSystemNotification(message.content))
      .map(message => message.content) ?? []
  );
}

export interface HistorySearchOptions {
  client: CosmewClient;
  initialHistory?: readonly string[];
  activeSessionId: () => string | undefined;
  inputWidth: () => number;
  isMounted: () => boolean;
  tick: () => number;
  reactiveRevision: () => unknown;
  getDraft: () => PasteState;
  updateDraft: (next: PasteState) => void;
  changeDraft: (next: PasteState, showMenu?: boolean) => void;
  reconcileDraft: (from: PasteState, to: PasteState) => PasteState;
  clearVimColumn: () => void;
  dismissMenu: () => void;
  report: (message: string) => void;
  rerender: () => void;
  clearNotice: () => void;
}

export function useHistorySearch(options: HistorySearchOptions) {
  const tr = useTranslateText();
  const {client} = options;
  const history = useHistory(options.initialHistory ?? sessionHistory(client));
  let navigation: {index: number; draft: PasteState} | null = null;
  const [search, setSearch] = createSignal<SearchState | null>(null);
  let searchRef: SearchState | null = null;
  let historyRequest = 0;

  const searchFilter = createMemo(
    () => {
      const current = search();
      return current ? {entries: current.entries, query: current.query} : null;
    },
    null,
    {
      equals: (prev, next) =>
        prev === next || (!!prev && !!next && prev.entries === next.entries && prev.query === next.query),
    },
  );
  const found = createMemo(() => {
    const state = searchFilter();
    if (!state) return [] as PromptHistoryEntry[];
    const needle = state.query.normalize('NFC').toLocaleLowerCase();
    return state.entries.filter(entry => entry.content.normalize('NFC').toLocaleLowerCase().includes(needle));
  });

  const setSearchState = (next: SearchState) => {
    searchRef = next;
    setSearch(next);
  };

  const loadSearch = (scope: PromptHistoryScope): PromptHistoryEntry[] => {
    const request = ++historyRequest;
    if (isRemoteClient(client)) {
      void callClient(client, 'promptHistory', {scope})
        .then(entries => {
          if (options.isMounted() && request === historyRequest && searchRef?.scope === scope)
            setSearchState({...searchRef, entries, selected: 0});
        })
        .catch(() => {
          if (options.isMounted() && request === historyRequest)
            options.report(tr('Prompt history unavailable.', 'Không tải được lịch sử lời nhắc.'));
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
              sessionId: options.activeSessionId() ?? '',
              content,
              timestamp: '',
            }))
        : [];
    }
  };

  const searchQuery = (query: string) => {
    const current = searchRef;
    if (current) setSearchState({...current, query, selected: 0});
  };

  const searchMove = (step: number) => {
    const current = searchRef;
    if (!current) return;
    const count = found().length;
    setSearchState({...current, selected: Math.max(0, Math.min(count - 1, current.selected + step))});
  };

  const searchSelect = (index: number) => {
    const current = searchRef;
    if (!current) return;
    const count = found().length;
    if (!count) return;
    setSearchState({...current, selected: Math.max(0, Math.min(count - 1, index))});
  };

  const searchOpen = () => {
    options.dismissMenu();
    if (searchRef) searchMove(1);
    // The search starts from what is typed (first line), like the reference; Esc restores the draft.
    else {
      let scope: PromptHistoryScope = 'everywhere';
      try {
        if (!isRemoteClient(client)) client.promptHistory({scope});
      } catch {
        scope = 'session';
      }
      const draft = options.getDraft();
      setSearchState({
        query: expandPastes(draft).split('\n')[0] ?? '',
        selected: 0,
        draft,
        scope,
        entries: loadSearch(scope),
      });
    }
  };

  const closeSearch = (restore: boolean) => {
    if (restore && searchRef) options.updateDraft(searchRef.draft);
    searchRef = null;
    setSearch(null);
    options.dismissMenu();
  };

  const acceptSearch = () => {
    const current = searchRef;
    if (!current) return false;
    const match = found()[current.selected];
    if (!match) closeSearch(true);
    else {
      searchRef = null;
      setSearch(null);
      options.changeDraft(createPasteState(match.content), false);
    }
  };

  const cycleScope = () => {
    const current = searchRef;
    if (!current) return;
    const scopes: PromptHistoryScope[] = ['session', 'project', 'everywhere'];
    const scope = scopes[(scopes.indexOf(current.scope) + 1) % scopes.length]!;
    setSearchState({...current, scope, entries: loadSearch(scope), selected: 0});
    options.clearNotice();
  };

  const queued = () => {
    options.tick();
    options.reactiveRevision();
    return client
      .queuedInput()
      .map(input => input.content)
      .filter(content => !isSyntheticSystemNotification(content));
  };

  const navigate = (direction: -1 | 1, historyOnly = false) => {
    const current = options.getDraft();
    // Multi-line input: the caret moves between lines first; history starts at the first/last line.
    const vertical = historyOnly ? null : verticalMove(current, direction, options.inputWidth());
    if (vertical) {
      options.updateDraft(options.reconcileDraft(current, vertical));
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
          if (!options.isMounted()) return;
          const reclaimedEntries = entries
            .map(e => e.content)
            .filter(content => !isSyntheticSystemNotification(content));
          if (reclaimedEntries.length) {
            const latest = options.getDraft();
            let nextState = createPasteState();
            for (const [index, entryContent] of reclaimedEntries.entries()) {
              if (index > 0) nextState = replaceRange(nextState, nextState.cursor, nextState.cursor, '\n');
              const normalized = safeText(entryContent.replace(/\r\n?/g, '\n'));
              if (!normalized.startsWith('!') && (normalized.length >= 1000 || normalized.split('\n').length >= 5)) {
                nextState = insertPaste(nextState, entryContent);
              } else {
                nextState = replaceRange(nextState, nextState.cursor, nextState.cursor, normalized);
              }
            }
            if (latest.value) {
              const prefix = nextState.value ? `${nextState.value}\n` : '';
              const shift = prefix.length;
              nextState = {
                value: `${prefix}${latest.value}`,
                cursor: shift + latest.value.length,
                pastes: [
                  ...nextState.pastes,
                  ...latest.pastes.map(paste => ({...paste, start: paste.start + shift, end: paste.end + shift})),
                ],
                nextPasteId: Math.max(nextState.nextPasteId, latest.nextPasteId),
              };
            }
            options.changeDraft(nextState, false);
          } else {
            if (waiting.some(text => text.startsWith('!')))
              options.report(
                tr(
                  'Queued shell commands stay queued while other input is present.',
                  'Lệnh shell vẫn nằm trong hàng chờ khi ô nhập có nội dung khác.',
                ),
              );
            options.rerender();
          }
        } catch {
          options.report(
            tr(
              'Queued input could not be retracted; draft kept.',
              'Không rút lại được nội dung đang chờ. Bản nháp vẫn được giữ.',
            ),
          );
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
    options.clearVimColumn();
    options.updateDraft(options.reconcileDraft(current, next));
    options.dismissMenu();
  };

  const handleSearchKey = (text: string, key: Key): boolean => {
    if (!searchRef) return false;
    if (key.ctrl && !key.meta && text.toLowerCase() === 'u') searchQuery('');
    else if (key.ctrl && !key.meta && text.toLowerCase() === 'p') searchMove(1);
    else if (key.ctrl && !key.meta && text.toLowerCase() === 'n') searchMove(-1);
    else if (key.backspace || key.delete) searchQuery(edit(createPasteState(searchRef.query), 'backspace').value);
    else if (!key.ctrl && !key.meta && !key.escape && !key.return && !key.tab && text)
      searchQuery(searchRef.query + safeText(text));
    return true;
  };

  return {
    search,
    found,
    isOpen: () => !!searchRef,
    isNavigating: () => !!navigation,
    resetNavigation: () => {
      navigation = null;
    },
    entries: () => history.entries,
    record: (content: string) => history.record(content),
    syncSessionHistory: () => {
      history.setEntries(items => sessionHistory(client).reduce((all, text) => recordHistory(all, text), items));
      navigation = null;
    },
    searchQuery,
    searchMove,
    searchSelect,
    searchOpen,
    closeSearch,
    acceptSearch,
    cycleScope,
    queued,
    navigate,
    handleSearchKey,
  };
}
