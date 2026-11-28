/** @jsxImportSource @opentui/solid */
import {createSignal, For, onMount, Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {BYPASS_PERMISSIONS_WARNING} from '@cosmew/contracts';
import {useClient, useStatus, type CosmewClient} from './contexts/client';
import {createKeybindings} from './contexts/keymap';
import {useOverlay} from './contexts/overlay';
import {useTerminalSize} from './contexts/terminal-size';
import {useTheme} from './contexts/theme';
import {Box, Text, TextLine, safeText, LiveDialog} from './ui';
import {ThemesDialog} from './features/themes';
import {HelpDialog} from './features/help';
import {ComposerView, useComposer} from './features/composer';
import {createPasteState} from './features/paste';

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

/** Migration shell: transcript placeholder, ported composer and feature dialogs. */
export function SolidShell(props: SolidShellProps) {
  const client = useClient();
  const theme = useTheme();
  const status = useStatus();
  const overlay = useOverlay();
  const terminal = useTerminalSize();
  const [notice, setNotice] = createSignal('');
  const [submitted, setSubmitted] = createSignal<string[]>([]);
  const command = (value: string) => {
    const name = value.trim();
    if (name === '/theme') overlay.open('theme', null);
    else if (name === '/help' || name === '?') overlay.open('help', null);
    else if (name) setNotice(`The Solid shell currently supports /theme and /help. Received ${safeText(name)}.`);
  };
  const runSuspended = async (work: () => void | Promise<void>) => {
    try {
      if (props.suspend) await props.suspend(work);
      else await work();
    } catch {
      setNotice('Terminal action failed; try again.');
    }
  };
  const composer = useComposer({
    onSubmit: value => {
      if (value.trim() === '?') command(value);
      else if (value.trim()) setSubmitted(previous => [...previous, safeText(value)]);
    },
    onCommand: value => {
      command(value);
    },
    get onEditor() {
      return props.onEdit
        ? () => {
            void runSuspended(async () => {
              const edited = await props.onEdit!(composer.content);
              if (edited !== undefined) composer.setDraft(createPasteState(edited), false);
            });
          }
        : undefined;
    },
    get onSuspend() {
      return props.onSuspend ? () => void runSuspended(() => props.onSuspend!()) : undefined;
    },
    get isActive() {
      return !overlay.active;
    },
    get inputWidth() {
      return Math.max(1, terminal().columns - 3);
    },
  });
  onMount(() => {
    if (props.initialCommand) command(props.initialCommand);
  });
  const interrupt = () => {
    if (overlay.active) {
      overlay.close();
      return;
    }
    if (composer.confirmExit()) {
      props.onExit?.();
      return;
    }
    if (composer.notice === 'Press Ctrl-C again to exit') composer.flash('Press Ctrl+C again to exit', 800);
  };
  createKeybindings({
    Global: {
      'app:interrupt': interrupt,
      'app:exit': () => {
        if (composer.pressEof()) props.onExit?.();
      },
    },
    Chat: {
      'chat:cancel': () => {
        if (overlay.active) overlay.close();
        else composer.interrupt();
      },
      'chat:cycleMode': () => {
        if (composer.shortcuts) {
          composer.interrupt();
          return;
        }
        if (!overlay.active && !composer.busy) client.cyclePermissionMode();
      },
    },
    Select: {
      'select:cancel': () => {
        if (!overlay.active) return false;
        overlay.close();
      },
    },
  });
  return (
    <Box flexDirection="column" width={terminal().columns} height={terminal().rows}>
      <Box flexDirection="column" flexGrow={1}>
        <Text bold color={theme.color('accent')}>
          Cosmew
        </Text>
        <TextLine color={theme.color('foregroundMuted')}>Solid + OpenTUI · /theme · /help</TextLine>
        <Show when={status().permissionMode === 'bypassPermissions'}>
          <TextLine color={theme.color('error')}>{BYPASS_PERMISSIONS_WARNING}</TextLine>
        </Show>
        {props.slots?.transcript ?? <For each={submitted()}>{value => <TextLine>{`❯ ${value}`}</TextLine>}</For>}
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
        <Show when={notice()}>
          <TextLine color={theme.color('warning')}>{notice()}</TextLine>
        </Show>
        {props.slots?.composer ?? (
          <ComposerView
            controller={composer}
            width={terminal().columns}
            isActive={!overlay.active}
            transcriptHint="? for shortcuts"
          />
        )}
        {props.slots?.status}
      </Show>
    </Box>
  );
}
export const Shell = SolidShell;
