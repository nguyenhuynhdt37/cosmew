import type {ToolCall} from '@cosmew/contracts';
import {parseMemoryCitations, parseSlashCommand} from '@cosmew/sdk';
import {copyToClipboard} from '../../clipboard';
import {routeCommand, type CommandHost} from '../../core/features/commands';
import {keymapStore} from '../../core/hooks/keymap/store';
import {ensureKeybindingsFile, keybindingsPath, loadKeybindings} from '../../core/hooks/keymap/user-config';
import type {TuiUpdateCheck, TuiUpdateResult} from '../../types';
import type {CosmewClient} from '../contexts/client';
import type {OverlayRouter} from '../contexts/overlay';
import type {ThemeValue} from '../contexts/theme';
import {DIFF_PANEL_RESIZE_MESSAGE} from '../features/diff';
import type {useNotices} from '../features/notices';
import {RESULT_PREFIX} from '../features/panels';
import {transcriptPlainText, type useTranscript} from '../features/transcript';
import {contextBlock} from '../features/usage';
import {safeText} from '../ui';
import {dismissalResult, openCommandChoiceDialog} from './command-choice-dialog';

export interface ShellCommandsOptions {
  client: CosmewClient;
  theme: ThemeValue;
  overlay: OverlayRouter;
  transcript: ReturnType<typeof useTranscript>;
  notices: ReturnType<typeof useNotices>;
  ready: () => boolean;
  isClosing: () => boolean;
  isMounted: () => boolean;
  isSubmissionBusy: () => boolean;
  commandBusy: () => boolean;
  shellCall: () => ToolCall | undefined;
  showHero: () => boolean;
  terminalColumns: () => number;
  diffOpen: () => boolean;
  setDiffOpen: (value: boolean | ((prev: boolean) => boolean)) => void;
  reset: () => void;
  submit: (text: string, label?: string) => Promise<boolean>;
  requestExit: () => void;
  editPlan: (plan: string) => Promise<string | undefined>;
  externalEditor: (initial: string, markdown?: boolean) => Promise<string | undefined>;
  runSuspended: (work: () => void | Promise<void>) => Promise<boolean>;
  onEdit?: (draft: string) => Promise<string | undefined>;
  checkForUpdate?: (options?: {force?: boolean; signal?: AbortSignal}) => Promise<TuiUpdateCheck | null>;
  runUpdate?: (options?: {targetVersion?: string; force?: boolean; signal?: AbortSignal}) => Promise<TuiUpdateResult>;
  markResumeDriftNotice: (text: string) => void;
  openDialog: (route: string, args?: string) => boolean;
  closeDialog: () => Promise<void> | void;
}

export function useShellCommands(options: ShellCommandsOptions) {
  const {client, theme, overlay, transcript, notices} = options;
  const commands = new Map<AbortController, Promise<unknown>>();
  let routing: string | undefined;
  let opened: {id: string; route: string; raw: string} | undefined;

  const commandNotice = (text: string) => {
    if (routing && !options.isSubmissionBusy() && !options.shellCall()) transcript.addCommand(routing, safeText(text));
    else notices.addNotice(text);
  };

  const open = (route: string, args?: string) => {
    if (options.isClosing() || (!options.ready() && route !== 'connect' && route !== 'models')) return;
    if (route === 'context' && !options.isSubmissionBusy() && !options.shellCall()) {
      transcript.addContext(routing ?? '/context', contextBlock(client));
      return;
    }
    if (route === 'diff') {
      if (options.terminalColumns() < 110) commandNotice(DIFF_PANEL_RESIZE_MESSAGE);
      else {
        options.setDiffOpen(value => !value);
        if (!options.diffOpen()) commandNotice('Diff panel hidden');
      }
      return;
    }
    if (route === 'keybindings') {
      void (async () => {
        const file = keybindingsPath();
        if (ensureKeybindingsFile(file)) notices.addNotice(`Created ${file} from the template.`);
        // The editor adapter edits a private copy; publish only to this user-owned keybindings file.
        const {readFile, writeFile} = await import('node:fs/promises');
        const text = await readFile(file, 'utf8');
        let edited: string | undefined;
        if (options.onEdit)
          await options.runSuspended(async () => {
            edited = await options.onEdit!(text);
          });
        else edited = await options.externalEditor(text);
        if (edited !== undefined) await writeFile(file, edited, {mode: 0o600});
        keymapStore.set(loadKeybindings(file));
      })().catch(() => notices.addNotice('Could not open keybindings in the editor.'));
      return;
    }
    if (!options.openDialog(route, args)) commandNotice(`Not implemented: ${safeText(route)}`);
  };

  const command = async (raw: string) => {
    if (!options.ready() || options.isClosing()) return false;
    const abort = new AbortController();
    const value = raw.trim() === '?' ? '/help' : raw;
    routing = value.trim();
    let id: string | undefined;
    let commandSession: string | undefined;
    let resetToHero = false;
    const lines: string[] = [];
    const host: CommandHost = {
      client,
      signal: abort.signal,
      busy: options.commandBusy,
      open,
      notice: text => {
        options.markResumeDriftNotice(text);
        if (resetToHero) notices.addNotice(text);
        else if (id) lines.push(safeText(text));
        else commandNotice(text);
      },
      reset: () => {
        options.reset();
        resetToHero = options.showHero() && parseSlashCommand(value).definition?.handler === 'clear';
      },
      setTheme: themeId => theme.engine.setTheme(themeId),
      checkForUpdate: options.checkForUpdate,
      runUpdate: options.runUpdate,
      submit: options.submit,
      exit: options.requestExit,
      exportTranscript: () => safeText(parseMemoryCitations(transcriptPlainText(transcript.snapshot())).content),
      editPlanFile: text => options.editPlan(text),
      responseText: index => {
        for (let i = transcript.items.length - 1; i >= 0; i--) {
          const item = transcript.items[i]!;
          if (item.role !== 'assistant' || item.streaming || item.interrupted || item.errorText || !item.parts?.length)
            continue;
          const text = safeText(parseMemoryCitations(item.content).content).trim();
          if (text && --index === 0) return text;
        }
      },
      copyText: async text =>
        !!text &&
        !!process.stdout.isTTY &&
        copyToClipboard(text, {terminal: sequence => process.stdout.write(sequence)}),
      choose: (title, choices, writeKey) =>
        openCommandChoiceDialog(overlay, abort.signal, title, choices, writeKey, options.terminalColumns),
      beforeWork: async () => {
        if (options.isSubmissionBusy() || options.shellCall()) return;
        commandSession = client.activeSession()?.id;
        id = transcript.beginCommand(safeText(value.trim()));
        await new Promise<void>(resolve => setImmediate(resolve));
        abort.signal.throwIfAborted();
      },
    };
    const task = routeCommand(host, value);
    if (options.isClosing()) return;
    commands.set(abort, task);
    try {
      return await task;
    } finally {
      commands.delete(abort);
      if (id && options.isMounted()) {
        if (client.activeSession()?.id === commandSession)
          transcript.finishCommand(id, abort.signal.aborted ? ['Command cancelled.'] : lines);
        else if (abort.signal.aborted || lines.includes('Review cancelled: conversation changed.'))
          notices.addNotice('Command cancelled: conversation changed.');
      }
      if (routing === value.trim()) routing = undefined;
    }
  };

  const closeOverlay = () => {
    const info = opened;
    if (info && overlay.active?.id === info.id) {
      opened = undefined;
      const result = dismissalResult(info.route, info.raw);
      transcript.addCommand(
        result.prompt.replace(/^❯ /, ''),
        ...result.result.map(line =>
          line.startsWith(RESULT_PREFIX) ? line.slice(RESULT_PREFIX.length) : line.slice(5),
        ),
      );
    }
    void options.closeDialog();
  };

  return {
    commands,
    open,
    command,
    closeOverlay,
    recordOpened: (id: string, route: string) => {
      transcript.flush();
      opened = routing ? {id, route, raw: routing} : undefined;
    },
  };
}
