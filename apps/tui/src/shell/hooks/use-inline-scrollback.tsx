/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, on, untrack, type Accessor} from 'solid-js';
import {useRenderer, writeSolidToScrollback} from '@opentui/solid';
import type {ClientStatus} from '../../contexts/client';
import {useDisplayMode} from '../../contexts/display-mode';
import {TerminalSizeProvider} from '../../contexts/terminal-size';
import {ThemeProvider, type ThemeValue} from '../../contexts/theme';
import {UiLanguageProvider, useUiLanguage} from '../../contexts/ui-language';
import {TranscriptItem as TranscriptItemView} from '../../features/transcript/item/main';
import type {TranscriptItem} from '../../features/transcript/model';
import {WelcomeHero} from '../../features/welcome/hero/main';
import type {HeroSessionSummary} from '../../features/welcome/hero/logic';
import type {WelcomeUpdateHint} from '../../features/welcome/types';
import {Box} from '../../ui/primitives/primitives';
import {isTranscriptItemSettled} from './inline-scrollback-math';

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
