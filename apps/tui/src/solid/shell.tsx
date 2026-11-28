/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createSignal, For, onMount, Show, onCleanup} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {BYPASS_PERMISSIONS_WARNING} from '@cosmew/contracts';
import {useStatus, useClientState, type CosmewClient} from './contexts/client';
import {createKeybindings} from './contexts/keymap';
import {useOverlay} from './contexts/overlay';
import {useTerminalSize} from './contexts/terminal-size';
import {useTheme} from './contexts/theme';
import {Box, Text, TextLine, safeText, LiveDialog} from './ui';
import {ThemesDialog} from './features/themes';
import {HelpDialog} from './features/help';
import {keymapStore} from '../ink/hooks/keymap/store';
import {footerShortcutColumns} from './features/help/logic';
import {useTranscript, useDetailedTranscript} from './features/transcript';
import {TranscriptViewport} from './features/transcript/viewport';
import {Welcome} from './features/welcome';
import {ComposerFooter} from './features/status';
import {useContextMeter} from './features/context-meter';
import {Notices, useNotices} from './features/notices';
import {Diff, DiffSidePanel, useDiff, diffPanelLayout, DIFF_PANEL_RESIZE_MESSAGE} from './features/diff';

export interface SolidAppSlots {
  transcript?: JSX.Element;
  plan?: JSX.Element;
  composer?: JSX.Element;
  status?: JSX.Element;
}

export interface SolidShellProps {
  slots?: SolidAppSlots;
  client?: CosmewClient;
  initialCommand?: string;
  onExit?: () => void;
  onEdit?: (draft: string) => Promise<string | undefined>;
  onSuspend?: () => void | Promise<void>;
  suspend?: (work: () => void | Promise<void>) => Promise<void>;
}

/** Transitional Solid composition; feature ports share the SDK snapshot and central keymap. */
export function SolidShell(props: SolidShellProps) {
  const theme = useTheme();
  const status = useStatus();
  const overlay = useOverlay();
  const terminal = useTerminalSize();
  const [draft, setDraft] = createSignal('');
  const transcript = useTranscript();
  const clientState = useClientState();
  const preferences = createMemo(() => {
    clientState.revision();
    return clientState.client.userPreferences();
  });
  const verbose = createMemo(() => preferences().verbose);
  const detail = useDetailedTranscript(verbose());
  createEffect(() => detail.setDetailed(verbose()));
  const notices = useNotices();
  const context = useContextMeter(draft);
  const [diffOpen, setDiffOpen] = createSignal(false);
  const [diffFocused, setDiffFocused] = createSignal(false);
  const diff = useDiff(() => diffOpen() || overlay.active?.id === 'diff');
  const diffLayout = () => diffPanelLayout(terminal().columns, diffOpen());
  const [shortcuts, setShortcuts] = createSignal(false);
  const [keymapRevision, refreshKeymap] = createSignal(0);
  onCleanup(keymapStore.subscribe(() => refreshKeymap(value => value + 1)));
  const shortcutColumns = () => {
    keymapRevision();
    return footerShortcutColumns(true);
  };
  const [exitPending, setExitPending] = createSignal(false);
  const [notice, setNotice] = createSignal('');
  const [submitted, setSubmitted] = createSignal<string[]>([]);
  createEffect(() => {
    if (diffOpen() && terminal().columns < 110) {
      setDiffOpen(false);
      setDiffFocused(false);
      setNotice(DIFF_PANEL_RESIZE_MESSAGE);
    }
  });
  let lastInterrupt = 0;
  const command = (value: string) => {
    const name = value.trim();
    setShortcuts(false);
    if (name === '/theme') overlay.open('theme', null);
    else if (name === '/help' || name === '?') overlay.open('help', null);
    else if (name === '/diff') {
      if (terminal().columns >= 110) setDiffOpen(value => !value);
      else
        overlay.open('diff', () => (
          <Diff
            report={diff.report()}
            width={terminal().columns}
            isActive
            onRefresh={() => {
              void diff.refresh();
            }}
          />
        ));
    } else if (name)
      setNotice(`The Solid shell currently supports /theme, /help and /diff. Received ${safeText(name)}.`);
  };
  onMount(() => {
    if (props.initialCommand) command(props.initialCommand);
  });
  const interrupt = () => {
    if (overlay.active) {
      overlay.close();
      return;
    }
    if (detail.detailed) {
      detail.setDetailed(false);
      return;
    }
    if (draft()) {
      setDraft('');
      setExitPending(false);
      lastInterrupt = 0;
      return;
    }
    const now = Date.now();
    if (lastInterrupt && now - lastInterrupt < 800) {
      props.onExit?.();
      return;
    }
    lastInterrupt = now;
    setExitPending(true);
  };
  const runSuspended = async (work: () => void | Promise<void>) => {
    try {
      if (props.suspend) await props.suspend(work);
      else await work();
    } catch {
      setNotice('Terminal action failed; try again.');
    }
  };
  createKeybindings({
    DiffPanel: {
      'diff:focus': () => {
        if (!diffLayout().visible || overlay.active || detail.detailed) return false;
        setDiffFocused(true);
      },
      'diff:blur': () => {
        if (!diffFocused()) return false;
        setDiffFocused(false);
      },
    },
    Global: {
      'app:interrupt': interrupt,
      'app:toggleTranscript': () => {
        if (!overlay.active) detail.toggleDetailed();
      },
      'app:exit': () => {
        if (!draft()) interrupt();
      },
    },
    Chat: {
      'chat:cancel': () => {
        if (overlay.active) overlay.close();
        else if (detail.detailed) detail.setDetailed(false);
        else setShortcuts(false);
      },
    },
    Select: {
      'select:cancel': () => {
        if (!overlay.active) return false;
        overlay.close();
      },
    },
    Help: {
      'help:dismiss': () => {
        if (!shortcuts()) return false;
        setShortcuts(false);
      },
    },
  });
  createKeybindings(
    {
      Chat: {
        'chat:submit': () => {
          const value = draft();
          setDraft('');
          setExitPending(false);
          if (value.trim().startsWith('/') || value.trim() === '?') command(value);
          else if (value.trim()) setSubmitted(previous => [...previous, safeText(value)]);
        },
        'chat:newline': () => {
          setDraft(value => value + '\n');
        },
        'chat:externalEditor': () => {
          if (props.onEdit)
            void runSuspended(async () => {
              const edited = await props.onEdit!(draft());
              if (edited !== undefined) setDraft(edited);
            });
        },
        'chat:suspend': () => {
          if (props.onSuspend) void runSuspended(() => props.onSuspend!());
        },
      },
    },
    {
      isActive: () => !overlay.active && !detail.detailed && !diffFocused(),
      onKey: (input, key) => {
        if (
          key.eventType === 'release' ||
          key.ctrl ||
          key.meta ||
          key.escape ||
          key.return ||
          key.tab ||
          key.upArrow ||
          key.downArrow ||
          key.leftArrow ||
          key.rightArrow
        )
          return;
        if (key.backspace || key.delete) {
          setDraft(value => Array.from(value).slice(0, -1).join(''));
          return true;
        }
        if (input === '?' && !draft()) {
          setShortcuts(value => !value);
          return true;
        }
        if (input) {
          setDraft(value => (value + safeText(input)).slice(0, 65536));
          setExitPending(false);
          return true;
        }
      },
    },
  );
  return (
    <Box flexDirection="column" width={terminal().columns} height={terminal().rows}>
      <Box flexDirection="row" flexGrow={1} minHeight={overlay.active ? 2 : 1}>
        {props.slots?.transcript ?? (
          <Box flexDirection="column" flexGrow={1} minHeight={1}>
            <Show when={overlay.active}>
              <Box height={1} flexShrink={0}>
                <Text bold color={theme.color('accent')}>
                  Cosmew
                </Text>
              </Box>
            </Show>
            <TranscriptViewport
              items={[
                ...transcript.items,
                ...submitted().map((content, index) => ({id: `submitted-${index}`, role: 'user' as const, content})),
              ]}
              width={diffLayout().mainWidth}
              detailed={detail.detailed}
              isActive={!overlay.active && !diffFocused()}
              activityKeys={detail.detailed || (!draft() && !shortcuts())}
              showTurnDuration={preferences().showTurnDuration}
              model={status().selection?.modelId}
              onExitDetailed={() => detail.setDetailed(false)}
            >
              <Welcome status={status()} width={diffLayout().mainWidth} />
              <TextLine color={theme.color('foregroundMuted')}>Solid + OpenTUI · /theme · /help</TextLine>
              <Show when={status().permissionMode === 'bypassPermissions'}>
                <TextLine color={theme.color('error')}>{BYPASS_PERMISSIONS_WARNING}</TextLine>
              </Show>
              <Notices notices={notices.notices()} width={diffLayout().mainWidth} />
            </TranscriptViewport>
          </Box>
        )}
        <Show when={diffLayout().visible}>
          <DiffSidePanel
            report={diff.report()}
            width={diffLayout().panelWidth}
            height={Math.max(1, terminal().rows - 3)}
            isActive={!overlay.active && !detail.detailed}
            focused={diffFocused()}
            onClose={() => {
              setDiffOpen(false);
              setDiffFocused(false);
            }}
            onFocus={() => setDiffFocused(true)}
            onBlur={() => setDiffFocused(false)}
            onNotice={setNotice}
            onChangeBase={base => {
              void diff.refresh(base);
            }}
          />
        </Show>
      </Box>
      {props.slots?.plan}
      <Show
        when={!overlay.active}
        fallback={
          <Show when={overlay.active} keyed>
            {entry => (
              <LiveDialog rows={Math.max(1, terminal().rows - 2)}>
                {entry.id === 'theme' ? (
                  <ThemesDialog />
                ) : entry.id === 'help' ? (
                  <HelpDialog onCommand={command} />
                ) : typeof entry.content === 'function' ? (
                  entry.content()
                ) : (
                  entry.content
                )}
              </LiveDialog>
            )}
          </Show>
        }
      >
        <Show when={shortcuts()}>
          <Show
            when={terminal().columns >= 97}
            fallback={<For each={shortcutColumns().flat()}>{row => <TextLine>{row}</TextLine>}</For>}
          >
            <Box flexDirection="row">
              <For each={shortcutColumns()}>
                {(column, at) => (
                  <Box flexDirection="column" width={[24, 35, 34][at()]}>
                    <For each={column}>{row => <TextLine>{row}</TextLine>}</For>
                  </Box>
                )}
              </For>
            </Box>
          </Show>
        </Show>
        <Show when={notice()}>
          <TextLine color={theme.color('warning')}>{notice()}</TextLine>
        </Show>
        <Show when={!detail.detailed}>
          {props.slots?.composer ?? <TextLine>{`❯ ${draft()}▏`}</TextLine>}
          {props.slots?.status ?? (
            <ComposerFooter
              mode={status().permissionMode}
              width={terminal().columns}
              context={{usedTokens: context().estimateTokens, modelLimitTokens: context().limitTokens ?? null}}
              message={exitPending() ? 'Press Ctrl+C again to exit' : undefined}
              transcriptHint="? for shortcuts"
            />
          )}
        </Show>
      </Show>
    </Box>
  );
}
export const Shell = SolidShell;
