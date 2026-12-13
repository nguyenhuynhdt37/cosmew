/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, on, untrack, type Accessor} from 'solid-js';
import {useRenderer, writeSolidToScrollback} from '@opentui/solid';
import type {ClientStatus} from '../contexts/client';
import {ThemeProvider, type ThemeValue} from '../contexts/theme';
import {UiLanguageProvider, useUiLanguage} from '../contexts/ui-language';
import {TerminalSizeProvider} from '../contexts/terminal-size';
import {useDisplayMode} from '../contexts/display-mode';
import {TranscriptItem as TranscriptItemView} from '../features/transcript/transcript-item';
import type {TranscriptItem} from '../../core/features/transcript/logic';
import {WelcomeHero} from '../features/welcome';
import type {WelcomeUpdateHint} from '../../core/features/welcome/types';
import type {HeroSessionSummary} from '../../core/features/welcome/hero-logic';
import {Box} from '../ui';

export function isTranscriptItemSettled(item: TranscriptItem): boolean {
  return !item.streaming && !item.commandPending;
}

export interface InlineFooterHeightInput {
  terminalRows: number;
  ready: boolean;
  hasInContextOverlay: boolean;
  overlayId?: string;
  liveItemCount: number;
  working: boolean;
  composerVisualRows: number;
  composerMaxRows: number;
  autocompleteItems: number;
  hasShortcuts: boolean;
  hasSearch: boolean;
  hasPlan: boolean;
  planSteps: number;
  queuedCount: number;
  bannerRows: number;
  noticeRows: number;
}

/** Deterministic, anti-thrash footer height budget for OpenTUI split-footer Inline mode. */
export function computeInlineFooterHeight(input: InlineFooterHeightInput): number {
  const maxRows = Math.max(4, input.terminalRows - 1);
  if (!input.ready) {
    return Math.min(maxRows, Math.max(10, Math.min(20, input.terminalRows - 2)));
  }
  if (input.hasInContextOverlay) {
    const preferred =
      input.overlayId?.startsWith('plan:') || input.overlayId === 'theme'
        ? Math.floor(input.terminalRows * 0.72)
        : Math.floor(input.terminalRows * 0.6);
    return Math.min(maxRows, Math.max(11, Math.min(24, preferred)));
  }
  if (input.hasShortcuts) {
    return Math.min(maxRows, Math.max(10, Math.min(18, input.terminalRows - 3)));
  }
  if (input.hasSearch) {
    return Math.min(maxRows, Math.max(10, Math.min(16, input.terminalRows - 3)));
  }
  const editorRows = Math.max(1, Math.min(input.composerMaxRows, input.composerVisualRows));
  const autocompleteRows =
    input.autocompleteItems > 0 ? 1 + Math.min(input.autocompleteItems, input.terminalRows < 16 ? 3 : 5) : 0;
  const queuedRows = input.queuedCount > 0 ? 1 + Math.min(3, input.queuedCount) : 0;
  const spinnerRows = input.working ? 2 : 0;
  const planRows = input.hasPlan && input.working ? Math.min(6, Math.max(2, input.planSteps + 1)) : 0;
  const liveRows = input.liveItemCount > 0 ? Math.max(4, Math.min(12, Math.floor(input.terminalRows * 0.35))) : 0;
  // Rule top + editor rows + rule bottom + hint + status footer + banners/notices
  const chromeRows = 4 + editorRows + input.bannerRows + Math.min(3, input.noticeRows);
  const total = chromeRows + autocompleteRows + queuedRows + spinnerRows + planRows + liveRows;
  return Math.max(5, Math.min(maxRows, total));
}

export interface InlineScrollbackOptions {
  items: Accessor<readonly TranscriptItem[]>;
  ready: Accessor<boolean>;
  theme: ThemeValue;
  status: Accessor<ClientStatus>;
  heroMetadata: Accessor<
    | {
        recentSessions: readonly HeroSessionSummary[];
        skillCount: number;
        mcpConnected: number;
        mcpTotal: number;
      }
    | undefined
  >;
  updateAvailable?: Accessor<WelcomeUpdateHint | undefined>;
  verbose: Accessor<boolean>;
  showTurnDuration: Accessor<boolean>;
  model: Accessor<string | undefined>;
  columns: Accessor<number>;
  terminalRows: Accessor<number>;
  /** Optional custom sink used in unit tests where native split-footer is unavailable. */
  onCommitTestItem?: (kind: 'welcome' | 'item', id: string) => void;
}

/**
 * Commits settled welcome and transcript items exactly once into OpenTUI's native
 * terminal scrollback while keeping only active streaming turns inside the live footer.
 */
export function useInlineScrollback(options: InlineScrollbackOptions) {
  const display = useDisplayMode();
  const {language} = useUiLanguage();
  let renderer: ReturnType<typeof useRenderer> | undefined;
  try {
    renderer = useRenderer();
  } catch {
    renderer = undefined;
  }

  const [committedCount, setCommittedCount] = createSignal(0);
  const committedIds = new Set<string>();
  let committedWelcome = false;
  let pendingReplay = false;

  const canCommitNative = () =>
    Boolean(
      renderer &&
      !renderer.isDestroyed &&
      display.inlineActive() &&
      display.nativeSplitSupported() &&
      renderer.screenMode === 'split-footer' &&
      renderer.externalOutputMode === 'capture-stdout',
    );

  const canCommit = () => canCommitNative() || Boolean(options.onCommitTestItem);

  const commitWelcomeBlock = () => {
    if (committedWelcome || !canCommit()) return;
    committedWelcome = true;
    options.onCommitTestItem?.('welcome', 'welcome');
    if (!canCommitNative() || !renderer) return;
    const snapshotStatus = untrack(options.status);
    const meta = untrack(options.heroMetadata);
    const updateHint = untrack(() => options.updateAvailable?.());
    const engine = options.theme.engine;
    const initialLanguage = untrack(language);
    const cols = Math.max(1, untrack(options.columns));
    const availableRows = Math.max(12, Math.min(24, untrack(options.terminalRows) - 6));
    try {
      writeSolidToScrollback(renderer, ctx => (
        <ThemeProvider engine={engine}>
          <TerminalSizeProvider>
            <UiLanguageProvider initialLanguage={initialLanguage}>
              <Box flexDirection="column" width={ctx.width || cols} paddingBottom={1}>
                <WelcomeHero
                  status={snapshotStatus}
                  width={ctx.width || cols}
                  availableRows={availableRows}
                  inline
                  displayMode="inline"
                  updateAvailable={updateHint}
                  recentSessions={meta?.recentSessions}
                  skillCount={meta?.skillCount}
                  mcpConnected={meta?.mcpConnected}
                  mcpTotal={meta?.mcpTotal}
                  animate={false}
                />
              </Box>
            </UiLanguageProvider>
          </TerminalSizeProvider>
        </ThemeProvider>
      ));
    } catch {
      /* fall back silently if renderer transitioned concurrently */
    }
  };

  const commitTranscriptItem = (item: TranscriptItem) => {
    if (committedIds.has(item.id) || !canCommit()) return;
    committedIds.add(item.id);
    setCommittedCount(committedIds.size);
    options.onCommitTestItem?.('item', item.id);
    if (!canCommitNative() || !renderer) return;
    const engine = options.theme.engine;
    const initialLanguage = untrack(language);
    const verbose = untrack(options.verbose);
    const showTurnDuration = untrack(options.showTurnDuration);
    const model = untrack(options.model);
    try {
      writeSolidToScrollback(renderer, ctx => (
        <ThemeProvider engine={engine}>
          <TerminalSizeProvider>
            <UiLanguageProvider initialLanguage={initialLanguage}>
              <Box flexDirection="column" width={ctx.width}>
                <TranscriptItemView
                  item={item}
                  width={ctx.width}
                  verbose={verbose}
                  showTurnDuration={showTurnDuration}
                  model={model}
                  animate={false}
                  showSpinner={false}
                />
              </Box>
            </UiLanguageProvider>
          </TerminalSizeProvider>
        </ThemeProvider>
      ));
    } catch {
      /* fall back silently if renderer transitioned concurrently */
    }
  };

  const flushSettled = () => {
    if (!display.inlineActive() || !options.ready() || !canCommit()) return;
    if (pendingReplay && canCommitNative() && renderer) {
      pendingReplay = false;
      try {
        renderer.resetSplitFooterForReplay({clearSavedLines: false});
      } catch {
        /* ignore when terminal is not yet active */
      }
    }
    commitWelcomeBlock();
    const list = options.items();
    for (const item of list) {
      if (!isTranscriptItemSettled(item)) break;
      if (!committedIds.has(item.id)) {
        commitTranscriptItem(item);
      }
    }
  };

  const resetForReplay = () => {
    committedIds.clear();
    committedWelcome = false;
    setCommittedCount(0);
    if (display.inlineActive()) {
      pendingReplay = true;
      queueMicrotask(flushSettled);
    }
  };

  // When switching from Fullscreen -> Inline, replay the current conversation into native scrollback cleanly.
  createEffect(
    on(
      () => display.displayMode(),
      (mode, prev) => {
        if (mode === 'inline' && prev === 'fullscreen') {
          resetForReplay();
        }
      },
      {defer: true},
    ),
  );

  // Commit settled items whenever Inline surface is active and ready.
  createEffect(() => {
    display.inlineActive();
    display.surfaceRevision();
    options.ready();
    options.items();
    flushSettled();
  });

  const liveItems = createMemo(() => {
    if (!display.inlineActive() || !canCommit()) return options.items();
    committedCount();
    const list = options.items();
    const firstUncommitted = list.findIndex(item => !committedIds.has(item.id));
    return firstUncommitted < 0 ? [] : list.slice(firstUncommitted);
  });

  return {
    liveItems,
    committedCount,
    scrollbackActive: () => display.inlineActive() && canCommit(),
    resetForReplay,
    flushSettled,
  };
}
