import {createMemo, createSignal} from 'solid-js';
import {isSyntheticSystemNotification} from '@cosmew/contracts';
import type {PromptHistoryEntry, PromptHistoryScope} from '@cosmew/sdk';
import {useTranslateText} from '../../../contexts/ui-language';
import {callClient, isRemoteClient} from '../../../platform/client-call';
import type {CosmewClient} from '../../../contexts/client';
import {verticalMove} from '../logic';
import {readClipboardText} from '../../../platform/clipboard/main';
import type {Key} from '../../../platform/input/opentui-key';
import {applyCursorEditKey, insertAtCursor} from '../../../ui/input/text-cursor';
import {recordHistory, useHistory} from '../../history/main';
import {createPasteState, expandPastes, type PasteState} from '../../paste/main';
import type {SearchState} from '../types';
import {retractQueuedIntoDraft} from './retract-queued';

export type {SearchState};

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

  const searchQuery = (query: string, cursor = query.length) => {
    const current = searchRef;
    if (!current) return;
    const queryChanged = query !== current.query;
    setSearchState({
      ...current,
      query,
      queryCursor: Math.max(0, Math.min(cursor, query.length)),
      selected: queryChanged ? 0 : current.selected,
    });
  };

  const pasteSearch = (raw: string) => {
    const current = searchRef;
    if (!current) return;
    const next = insertAtCursor({text: current.query, cursor: current.queryCursor}, raw, true, 512);
    if (next) searchQuery(next.text, next.cursor);
  };

  const searchMove = (step: number, wrap = false) => {
    const current = searchRef;
    if (!current) return;
    const count = found().length;
    if (!count) return;
    const next = wrap
      ? (current.selected + step + count) % count
      : Math.max(0, Math.min(count - 1, current.selected + step));
    setSearchState({...current, selected: next});
  };

  const searchPage = (direction: -1 | 1) => {
    searchMove(direction * 5, false);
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
    if (searchRef) {
      // Nhấn Ctrl+R lặp lại duyệt sang mục cũ hơn kế tiếp và quay vòng về đầu khi hết danh sách.
      searchMove(1, true);
      return;
    }
    // Tìm kiếm bắt đầu từ nội dung đã gõ (dòng đầu); Esc khôi phục nguyên bản nháp.
    let scope: PromptHistoryScope = 'everywhere';
    try {
      if (!isRemoteClient(client)) client.promptHistory({scope});
    } catch {
      scope = 'session';
    }
    const draft = options.getDraft();
    const initialQuery = expandPastes(draft).split('\n')[0] ?? '';
    setSearchState({
      query: initialQuery,
      queryCursor: initialQuery.length,
      selected: 0,
      draft,
      scope,
      entries: loadSearch(scope),
    });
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

  const setScope = (scope: PromptHistoryScope) => {
    const current = searchRef;
    if (!current || current.scope === scope) return;
    setSearchState({...current, scope, entries: loadSearch(scope), selected: 0});
    options.clearNotice();
  };

  const cycleScope = (delta: 1 | -1 = 1) => {
    const current = searchRef;
    if (!current) return;
    const scopes: PromptHistoryScope[] = ['session', 'project', 'everywhere'];
    const scope = scopes[(scopes.indexOf(current.scope) + delta + scopes.length) % scopes.length]!;
    setScope(scope);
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
    // Ô nhập nhiều dòng: con trỏ di chuyển giữa các dòng trước; chỉ duyệt lịch sử khi ở dòng đầu/cuối.
    const vertical = historyOnly ? null : verticalMove(current, direction, options.inputWidth());
    if (vertical) {
      options.updateDraft(options.reconcileDraft(current, vertical));
      return;
    }
    const waiting = queued();
    if (direction < 0 && waiting.length) {
      void retractQueuedIntoDraft({
        client,
        current,
        waiting,
        isMounted: options.isMounted,
        getDraft: options.getDraft,
        changeDraft: options.changeDraft,
        report: options.report,
        rerender: options.rerender,
        tr,
      });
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
    const current = searchRef;
    if (!current) return false;
    if (key.ctrl && !key.meta && text.toLowerCase() === 'p') {
      searchMove(-1);
      return true;
    }
    if (key.ctrl && !key.meta && text.toLowerCase() === 'n') {
      searchMove(1);
      return true;
    }
    if (key.pageUp) {
      searchPage(-1);
      return true;
    }
    if (key.pageDown) {
      searchPage(1);
      return true;
    }
    const edited = applyCursorEditKey({text: current.query, cursor: current.queryCursor}, text, key, 512, () => {
      void readClipboardText().then(clip => {
        if (clip && options.isMounted() && searchRef) pasteSearch(clip);
      });
    });
    if (edited.handled && edited.next) {
      searchQuery(edited.next.text, edited.next.cursor);
    }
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
    pasteSearch,
    searchMove,
    searchPage,
    searchSelect,
    searchOpen,
    closeSearch,
    acceptSearch,
    setScope,
    cycleScope,
    queued,
    navigate,
    handleSearchKey,
  };
}
