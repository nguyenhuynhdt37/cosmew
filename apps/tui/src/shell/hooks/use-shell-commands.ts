import type {ToolCall} from '@cosmew/contracts';
import {parseMemoryCitations, parseSlashCommand, type DisplayMode} from '@cosmew/sdk';
import type {CosmewClient} from '../../contexts/client';
import type {OverlayRouter} from '../../contexts/overlay';
import type {ThemeValue} from '../../contexts/theme';
import {useTranslateText, useUiLanguage} from '../../contexts/ui-language';
import {DIFF_PANEL_RESIZE_MESSAGE} from '../../features/diff/logic';
import {transcriptPlainText} from '../../features/transcript/model';
import type {useTranscript} from '../../features/transcript/use-transcript';
import {contextBlock} from '../../features/usage/main';
import {keymapStore} from '../../keymap/store';
import {cosmewKeybindingsPath, ensureKeybindingsFile, keybindingsPath, loadKeybindings} from '../../keymap/user-config';
import {copyToClipboard} from '../../platform/clipboard/main';
import type {TuiUpdateCheck, TuiUpdateResult} from '../../types';
import type {useNotices} from '../../ui/feedback/notices';
import {safeText} from '../../ui/primitives/text-line';
import {routeCommand, type CommandHost} from '../commands/main';
import {dismissalResult, RESULT_PREFIX} from '../commands/result-lines';
import {openCommandChoiceDialog} from '../dialogs/command-choice-dialog';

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
  displayMode?: () => DisplayMode;
  setDisplayMode?: (mode: DisplayMode) => Promise<void> | void;
  inlineActive?: () => boolean;
  diffOpen: () => boolean;
  setDiffOpen: (value: boolean | ((prev: boolean) => boolean)) => void;
  setDiffFocused?: (value: boolean) => void;
  reset: () => void;
  submit: (text: string, label?: string) => Promise<boolean>;
  requestExit: () => void;
  editPlan: (plan: string) => Promise<string | undefined>;
  externalEditor: (initial: string, markdown?: boolean) => Promise<string | undefined>;
  runSuspended: (work: () => void | Promise<void>) => Promise<boolean>;
  onEdit?: (draft: string) => Promise<string | undefined>;
  writeTerminal?: (sequence: string) => void;
  copyText?: (text: string) => Promise<boolean>;
  startSideQuestion?: (question: string) => void;
  checkForUpdate?: (options?: {force?: boolean; signal?: AbortSignal}) => Promise<TuiUpdateCheck | null>;
  runUpdate?: (options?: {targetVersion?: string; force?: boolean; signal?: AbortSignal}) => Promise<TuiUpdateResult>;
  onUpdateCheckResult?: (result: TuiUpdateCheck | null) => void;
  onUpdateRunResult?: (result: TuiUpdateResult) => void;
  openDialog: (route: string, args?: string) => boolean;
  closeDialog: () => Promise<void> | void;
}

export function useShellCommands(options: ShellCommandsOptions) {
  const {client, theme, overlay, transcript, notices} = options;
  const {language} = useUiLanguage();
  const tr = useTranslateText();
  const commands = new Map<AbortController, Promise<unknown>>();
  let activeOpenPrompt: string | undefined;
  let opened: {id: string; route: string; raw: string} | undefined;

  const commandNotice = (text: string, prompt?: string) => {
    if (prompt && !options.isSubmissionBusy() && !options.shellCall()) transcript.addCommand(prompt, safeText(text));
    else notices.addNotice(text);
  };

  const openRoute = (route: string, args?: string, prompt?: string) => {
    if (options.isClosing() || (!options.ready() && route !== 'connect' && route !== 'models')) return;
    if (route === 'context' && !options.isSubmissionBusy() && !options.shellCall()) {
      transcript.addContext(prompt ?? '/context', contextBlock(client));
      return;
    }
    if (route === 'diff') {
      if (options.inlineActive?.() || options.terminalColumns() < 110) {
        const previousPrompt = activeOpenPrompt;
        activeOpenPrompt = prompt;
        try {
          if (options.openDialog('diff', args)) return;
        } finally {
          activeOpenPrompt = previousPrompt;
        }
        commandNotice(DIFF_PANEL_RESIZE_MESSAGE, prompt);
      } else {
        const next = !options.diffOpen();
        options.setDiffOpen(next);
        if (!next) {
          options.setDiffFocused?.(false);
          commandNotice('Diff panel hidden', prompt);
        }
      }
      return;
    }
    if (route === 'keybindings') {
      void (async () => {
        const target = cosmewKeybindingsPath();
        const source = keybindingsPath();
        if (source === target && ensureKeybindingsFile(target))
          notices.addNotice(`Created ${target} from the template.`);
        // Editor adapter sửa một bản sao riêng; chỉ công bố ra file keybindings Cosmew thuộc người dùng này.
        const {mkdir, readFile, writeFile} = await import('node:fs/promises');
        const {dirname} = await import('node:path');
        const text = await readFile(source, 'utf8');
        let edited: string | undefined;
        if (options.onEdit)
          await options.runSuspended(async () => {
            edited = await options.onEdit!(text);
          });
        else edited = await options.externalEditor(text);
        if (edited !== undefined) {
          await mkdir(dirname(target), {recursive: true, mode: 0o700});
          await writeFile(target, edited, {mode: 0o600});
          keymapStore.set(loadKeybindings(target));
        } else if (source === target) {
          keymapStore.set(loadKeybindings(target));
        }
      })().catch(() => notices.addNotice('Could not open keybindings in the editor.'));
      return;
    }
    const previousPrompt = activeOpenPrompt;
    activeOpenPrompt = prompt;
    try {
      if (!options.openDialog(route, args)) commandNotice(`Not implemented: ${safeText(route)}`, prompt);
    } finally {
      activeOpenPrompt = previousPrompt;
    }
  };

  const open = (route: string, args?: string) => openRoute(route, args);

  const command = async (raw: string) => {
    if (!options.ready() || options.isClosing()) return false;
    const abort = new AbortController();
    const value = raw.trim() === '?' ? '/help' : raw;
    const prompt = value.trim();
    let id: string | undefined;
    let commandSession: string | undefined;
    let resetToHero = false;
    const lines: string[] = [];
    const host: CommandHost = {
      client,
      uiLanguage: language(),
      signal: abort.signal,
      busy: options.commandBusy,
      open: (route, args) => openRoute(route, args, prompt),
      notice: text => {
        if (resetToHero) notices.addNotice(text);
        else if (id) lines.push(safeText(text));
        else commandNotice(text, prompt);
      },
      reset: () => {
        options.reset();
        resetToHero = options.showHero() && parseSlashCommand(value).definition?.handler === 'clear';
      },
      setTheme: themeId => theme.engine.setTheme(themeId),
      displayMode: options.displayMode,
      setDisplayMode: options.setDisplayMode,
      checkForUpdate: options.checkForUpdate
        ? async opts => {
            const result = await options.checkForUpdate!(opts);
            if (options.isMounted() && !options.isClosing()) options.onUpdateCheckResult?.(result);
            return result;
          }
        : undefined,
      runUpdate: options.runUpdate
        ? async opts => {
            const result = await options.runUpdate!(opts);
            if (options.isMounted() && !options.isClosing()) options.onUpdateRunResult?.(result);
            return result;
          }
        : undefined,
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
      copyText:
        options.copyText ??
        (async text => {
          if (!text) return false;
          const terminalWrite =
            options.writeTerminal ??
            (process.stdout.isTTY
              ? (sequence: string) => {
                  process.stdout.write(sequence);
                }
              : undefined);
          if (!terminalWrite) return false;
          return copyToClipboard(text, {terminal: terminalWrite});
        }),
      startSideQuestion: options.startSideQuestion,
      choose: (title, choices, writeKey) =>
        openCommandChoiceDialog(overlay, abort.signal, title, choices, writeKey, options.terminalColumns),
      beforeWork: async () => {
        if (options.isSubmissionBusy() || options.shellCall()) return;
        commandSession = client.activeSession()?.id;
        id = transcript.beginCommand(safeText(prompt));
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
          transcript.finishCommand(id, abort.signal.aborted ? [tr('Command cancelled.', 'Đã hủy lệnh.')] : lines);
        else if (abort.signal.aborted || lines.includes('Review cancelled: conversation changed.'))
          notices.addNotice(tr('Command cancelled: conversation changed.', 'Đã hủy lệnh vì phiên trò chuyện đã đổi.'));
      }
    }
  };

  const closeOverlay = () => {
    const info = opened;
    if (info && overlay.active?.id === info.id) {
      opened = undefined;
      const result = dismissalResult(info.route, info.raw, language());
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
      opened = activeOpenPrompt ? {id, route, raw: activeOpenPrompt} : undefined;
    },
  };
}
