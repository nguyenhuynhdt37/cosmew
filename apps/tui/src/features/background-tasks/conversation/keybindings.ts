import {usePaste} from '@opentui/solid';
import {onCleanup, type Accessor} from 'solid-js';
import {readClipboardText} from '../../../platform/clipboard/main';
import {useInputEnabled} from '../../../contexts/input-scope';
import {createKeybindings} from '../../../contexts/keymap';
import {backspaceUnicode} from '../../../ui/input/use-filterable-list';
import {safeText} from '../../../ui/primitives/text-line';

const composePasteDecoder = new TextDecoder();

export interface ConversationKeybindingsParams {
  composing: Accessor<boolean>;
  sending: Accessor<boolean>;
  pending: Accessor<AbortController | null>;
  focused: Accessor<string | undefined>;
  activityIds: Accessor<readonly string[]>;
  setComposing: (value: boolean) => void;
  setDraft: (next: string | ((value: string) => string)) => void;
  sendMessage: () => Promise<void>;
  onBack: () => void;
  onStop: () => void;
  onSwitch?: (delta: number) => void;
  openCompose: () => void;
  toggleDetailed: () => void;
  scrollBy: (delta: number) => void;
  pageUp: () => void;
  pageDown: () => void;
  toTop: () => void;
  toBottom: () => void;
  focusActivity: (delta: number) => void;
  toggleActivity: (id: string) => void;
}

export function useConversationKeybindings(params: ConversationKeybindingsParams): void {
  let mounted = true;
  let readingComposeClipboard = false;
  onCleanup(() => {
    mounted = false;
  });

  const appendComposeText = (raw: string) => {
    if (params.sending()) return;
    const clean = safeText(raw).replace(/\r\n?/g, ' ').replace(/\n/g, ' ');
    if (!clean) return;
    params.setDraft(value => (value + clean).slice(0, 100_000));
  };

  const composeEnabled = useInputEnabled(() => params.composing() && !params.sending());
  usePaste(event => {
    if (!composeEnabled() || event.defaultPrevented || event.propagationStopped) return;
    event.preventDefault();
    event.stopPropagation();
    appendComposeText(composePasteDecoder.decode(event.bytes));
  });

  createKeybindings(
    () =>
      params.composing()
        ? {
            AgentCompose: {
              'agentCompose:cancel': () => {
                params.pending()?.abort();
                params.setComposing(false);
              },
              'agentCompose:submit': () => {
                void params.sendMessage();
              },
              'agentCompose:delete': () => {
                if (!params.sending()) params.setDraft(value => backspaceUnicode(value));
              },
              'agentCompose:navigation': () => {},
            },
          }
        : {
            Select: {
              'select:cancel': () => {
                params.onBack();
              },
              'select:previous': () => {
                params.scrollBy(1);
              },
              'select:next': () => {
                params.scrollBy(-1);
              },
              'select:pageUp': () => {
                params.pageUp();
              },
              'select:pageDown': () => {
                params.pageDown();
              },
              'select:first': () => {
                params.toTop();
              },
              'select:last': () => {
                params.toBottom();
              },
            },
            Scroll: {
              'scroll:lineUp': () => {
                params.scrollBy(1);
              },
              'scroll:lineDown': () => {
                params.scrollBy(-1);
              },
              'scroll:pageUp': () => {
                params.pageUp();
              },
              'scroll:pageDown': () => {
                params.pageDown();
              },
              'scroll:top': () => {
                params.toTop();
              },
              'scroll:bottom': () => {
                params.toBottom();
              },
            },
            Transcript: {
              'transcript:focusPrevious': () => {
                params.focusActivity(-1);
              },
              'transcript:focusNext': () => {
                params.focusActivity(1);
              },
              'transcript:toggleItem': () => {
                const current = params.focused();
                if (!current || !params.activityIds().includes(current)) return false;
                params.toggleActivity(current);
              },
            },
            Global: {
              'app:toggleTranscript': () => {
                params.toggleDetailed();
              },
            },
            Footer: {
              'footer:messageAgent': () => {
                params.openCompose();
              },
              'footer:close': () => {
                params.onStop();
              },
              'footer:stop': () => {
                params.onStop();
              },
              'footer:next': () => {
                params.onSwitch?.(1);
              },
              'footer:previous': () => {
                params.onSwitch?.(-1);
              },
            },
          },
    {
      rawFirst: true,
      onKey: (input, key) => {
        if (!params.composing()) return false;
        if (key.eventType === 'release') return true;
        if (key.escape) {
          params.pending()?.abort();
          params.setComposing(false);
        } else if (key.return) void params.sendMessage();
        else if (!params.sending() && (key.ctrl || key.super || key.meta) && input.toLowerCase() === 'v') {
          if (readingComposeClipboard) return true;
          readingComposeClipboard = true;
          void readClipboardText()
            .then(clipboard => {
              if (mounted && composeEnabled() && clipboard) appendComposeText(clipboard);
            })
            .catch(() => undefined)
            .finally(() => {
              readingComposeClipboard = false;
            });
        } else if (!params.sending() && (key.backspace || key.delete)) {
          params.setDraft(value => backspaceUnicode(value));
        } else if (
          !params.sending() &&
          !key.ctrl &&
          !key.meta &&
          !key.super &&
          !key.upArrow &&
          !key.downArrow &&
          !key.leftArrow &&
          !key.rightArrow &&
          !key.tab &&
          input
        ) {
          appendComposeText(input);
        }
        return true;
      },
    },
  );
}
