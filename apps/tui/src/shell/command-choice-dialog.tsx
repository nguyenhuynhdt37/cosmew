/** @jsxImportSource @opentui/solid */
import {onCleanup, Show} from 'solid-js';
import type {UiLanguage} from '@cosmew/sdk';
import type {CommandChoice} from './commands/main';
import {InputScope} from '../contexts/input-scope';
import type {OverlayRouter} from '../contexts/overlay';
import {useTheme} from '../contexts/theme';
import {cancelledResult, closedResult, commandResult} from './commands/result-lines';
import {PickerDialog} from '../ui/dialog/picker-dialog';
import {Box} from '../ui/primitives/primitives';
import {LiveDialog} from '../ui/dialog/dialog-layout';
import {TextLine, safeText} from '../ui/primitives/text-line';

export function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise(resolve => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
    void work.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export function titlePart(text: string, limit: number): string {
  const characters = [
    ...safeText(text)
      .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
      .trim(),
  ];
  return characters.length <= limit ? characters.join('') : `${characters.slice(0, limit - 1).join('')}…`;
}

const EXTENSION_ROUTE_LABELS = new Map([
  ['mcp', 'trình quản lý MCP'],
  ['plugins', 'trình quản lý plugin'],
  ['hooks', 'trình quản lý hook'],
  ['extensions', 'tiện ích mở rộng'],
]);

export function dismissalResult(route: string, raw: string, language: UiLanguage = 'en') {
  const extension = EXTENSION_ROUTE_LABELS.get(route);
  if (language === 'vi' && extension) return commandResult(raw, `Đã đóng ${extension}`);
  switch (route) {
    case 'sessions':
      return cancelledResult(raw, 'Resume');
    case 'models':
      return cancelledResult(raw, 'Model picker');
    case 'effort':
      return cancelledResult(raw, 'Effort');
    case 'themes':
      return cancelledResult(raw, 'Theme picker');
    case 'rewind':
      return cancelledResult(raw, 'Rewind');
    case 'undo':
      return cancelledResult(raw, 'Undo');
    case 'connect':
    case 'accounts':
    case 'logout':
      return cancelledResult(raw, 'Account');
    case 'diff':
      return closedResult(raw, 'diff');
    case 'background-tasks':
      return closedResult(raw, 'tasks');
    default:
      return closedResult(raw, route === 'settings' ? 'config' : route);
  }
}

export function CommandChoiceDialog(props: {
  title: string;
  choices: readonly CommandChoice[];
  writeKey?: boolean;
  width: number;
  finish(selection?: {id: string; write: boolean}): void;
}) {
  let highlighted = props.choices[0]?.id;
  onCleanup(() => props.finish());
  return (
    <PickerDialog
      title={props.title}
      items={props.choices}
      width={props.width}
      message={props.writeKey ? 'Enter to copy · w to save to a file' : undefined}
      onHighlight={item => {
        highlighted = item.id;
      }}
      onSelect={item => props.finish({id: item.id, write: false})}
      onTextKey={
        props.writeKey
          ? (key, query) => {
              if (key !== 'w' || query || !highlighted) return false;
              props.finish({id: highlighted, write: true});
              return true;
            }
          : undefined
      }
    />
  );
}

export function openCommandChoiceDialog(
  overlay: OverlayRouter,
  signal: AbortSignal,
  title: string,
  choices: readonly CommandChoice[],
  writeKey: boolean | undefined,
  width: () => number,
): Promise<{id: string; write: boolean} | undefined> {
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise(resolve => {
    let settled = false;
    const finish = (selection?: {id: string; write: boolean}, close = Boolean(selection)) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', cancel);
      resolve(selection);
      if (close && overlay.active?.id === 'command-choice') overlay.close();
    };
    const cancel = () => finish(undefined, true);
    signal.addEventListener('abort', cancel, {once: true});
    overlay.open('command-choice', () => (
      <CommandChoiceDialog
        title={title}
        choices={choices}
        writeKey={writeKey}
        width={width()}
        finish={selection => finish(selection, Boolean(selection))}
      />
    ));
  });
}

export function ShellOverlayLayer(props: {
  overlay: OverlayRouter;
  columns: number;
  rows?: number;
  detailed: boolean;
  hidden?: boolean;
  overlayExitHint?: string;
  overlayNotice?: string;
  textSelection: boolean;
  selectionMessage: string;
}) {
  const theme = useTheme();
  const dialogRows = () => {
    const rows = props.rows;
    if (!rows || rows <= 0) return undefined;
    return Math.max(
      1,
      rows -
        (props.overlay.active?.fullScreen
          ? 0
          : (props.overlay.active?.id === 'theme' && rows < 20 ? 5 : 1) + (props.detailed ? 2 : 0)) -
        (props.textSelection ? 1 : 0) -
        (props.overlayExitHint ? 1 : 0) -
        (props.overlayNotice ? 1 : 0),
    );
  };
  return (
    <Show when={props.overlay.active?.content} keyed>
      {content => (
        <InputScope active={!props.hidden}>
          <Box
            flexDirection="column"
            flexShrink={0}
            position={!props.hidden && props.overlay.active?.fullScreen ? 'absolute' : 'relative'}
            top={0}
            left={0}
            width={props.columns}
            height={!props.hidden && props.overlay.active?.fullScreen && props.rows ? props.rows : undefined}
            visible={!props.hidden}
            maxHeight={props.hidden ? 0 : undefined}
            overflow="hidden"
            backgroundColor={theme.color('background')}
          >
            <Show when={props.overlayNotice}>
              {notice => (
                <TextLine width={props.columns} wrap="truncate-end" color={theme.color('warning')}>
                  {`⚠ ${notice()}`}
                </TextLine>
              )}
            </Show>
            <Show when={props.overlayExitHint}>
              {hint => (
                <TextLine width={props.columns} wrap="truncate-end" color={theme.color('warning')}>
                  {`⚠ ${hint()}`}
                </TextLine>
              )}
            </Show>
            <Show when={props.textSelection}>
              <TextLine width={props.columns} wrap="truncate-end" color={theme.color('info')}>
                {`ℹ ${props.selectionMessage}`}
              </TextLine>
            </Show>
            <LiveDialog rows={dialogRows()} fullScreen={Boolean(props.overlay.active?.fullScreen)}>
              {typeof content === 'function' ? content() : content}
            </LiveDialog>
          </Box>
        </InputScope>
      )}
    </Show>
  );
}
