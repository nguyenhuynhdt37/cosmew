/** @jsxImportSource @opentui/solid */
import {useTranslateText} from '../../contexts/ui-language';
import {createMemo, createSignal, For, onCleanup, onMount, Show} from 'solid-js';
import {usePaste} from '@opentui/solid';
import type {McpImportCandidate} from '@cosmew/sdk';
import {readClipboardText} from '../../../clipboard';
import {maskPasteSnippetLine} from '../../../core/features/mcp-manager/setup';
import {useClient} from '../../contexts/client';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {
  backspaceUnicode,
  Box,
  OpenDialogDetailStrip,
  OpenDialogFooter,
  OpenDialogHeader,
  OpenDialogLayout,
  openDialogInset,
  safeText,
  Text,
  useUiTheme,
  wrapText,
  type OpenDialogFooterAction,
  type OpenDialogStatusNotice,
} from '../../ui';
import {CandidateReview} from './review';
import type {SetupProps} from './setup-types';
import {DiscardForm, setupError, useSetupTask} from './setup-ui';

export type {SetupProps} from './setup-types';

const pasteDecoder = new TextDecoder();
const MAX_SNIPPET_LENGTH = 64 * 1024;

export function PasteSetup(
  props: SetupProps & {
    initialSnippet?: string;
    autoParse?: boolean;
    draftText?: () => string;
    onDraftTextChange?: (value: string) => void;
    onOpenManual?: (transport: 'http' | 'stdio') => void;
    onOpenReview?: (candidates: McpImportCandidate[], problems: string[]) => void;
  },
) {
  const tr = useTranslateText();
  const client = useClient();
  const theme = useTheme();
  const ui = useUiTheme();
  const task = useSetupTask();
  const [localText, setLocalText] = createSignal(props.initialSnippet ?? '');
  const text = () => (props.draftText ? props.draftText() : localText());
  const [problems, setProblems] = createSignal<string[]>([]);
  const [candidates, setCandidates] = createSignal<McpImportCandidate[]>([]);
  const [review, setReview] = createSignal(false);
  const [discard, setDiscard] = createSignal(false);

  const inset = () => openDialogInset(props.width);
  const contentWidth = () => Math.max(16, props.width - inset() * 2);

  const lines = createMemo(() => text().split('\n'));
  const maskedLines = createMemo(() => lines().map(line => maskPasteSnippetLine(safeText(line))));
  const hasMaskedValues = createMemo(() => maskedLines().some(item => item.masked));
  const previewLines = createMemo(() => {
    const all = maskedLines().map(item => item.text);
    const maxVisible = 8;
    if (all.length <= maxVisible) return {items: all, hiddenAbove: 0};
    return {items: all.slice(-maxVisible), hiddenAbove: all.length - maxVisible};
  });

  const updateText = (value: string) => {
    const clamped = value.slice(0, MAX_SNIPPET_LENGTH);
    if (props.onDraftTextChange) props.onDraftTextChange(clamped);
    else setLocalText(clamped);
    setProblems([]);
  };

  const appendRaw = (raw: string) => {
    const clean = raw.replace(/\r\n?/g, '\n');
    if (!clean) return;
    updateText(text() + clean);
  };

  const parseSnippet = (snippetText: string) => {
    if (!snippetText.trim()) {
      setProblems([
        tr(
          'Paste a link, npx/uvx command, or JSON snippet from the tool’s README first.',
          'Hãy dán liên kết, lệnh npx/uvx hoặc đoạn JSON từ README của công cụ.',
        ),
      ]);
      return;
    }
    setProblems([]);
    task.run(async (signal, owner) => {
      try {
        const result = await client.manageMcp({type: 'parse', text: snippetText}, signal);
        if (signal.aborted) return;
        setProblems(result.problems ?? []);
        if (result.candidates?.length) {
          if (props.onOpenReview) {
            props.onOpenReview(result.candidates, result.problems ?? []);
          } else {
            setCandidates(result.candidates);
            setReview(true);
          }
        } else if (!result.problems?.length) {
          setProblems([
            tr(
              'No MCP tools were found in that text. Check the link, command, or JSON and try again.',
              'Không tìm thấy công cụ MCP trong nội dung này. Kiểm tra liên kết, lệnh hoặc JSON rồi thử lại.',
            ),
          ]);
        }
      } catch (error) {
        if (!signal.aborted)
          setProblems([
            setupError(
              error,
              tr(
                'Could not read that setup text. Try pasting it again.',
                'Không đọc được nội dung thiết lập. Hãy dán lại.',
              ),
            ),
          ]);
      } finally {
        if (signal.aborted && !owner.aborted)
          setProblems([tr('Preview cancelled. Your draft is still here.', 'Đã hủy xem trước. Bản nháp vẫn được giữ.')]);
      }
    });
  };

  onMount(() => {
    if (props.autoParse && props.initialSnippet?.trim()) {
      parseSnippet(props.initialSnippet);
    }
  });

  let mounted = true;
  let readingClipboard = false;
  onCleanup(() => {
    mounted = false;
  });

  const pasteFromClipboard = (autoPreview: boolean) => {
    if (readingClipboard || task.busy()) return;
    readingClipboard = true;
    const reader = props.readClipboard ?? readClipboardText;
    void Promise.resolve()
      .then(() => reader())
      .then(clip => {
        if (!mounted) return;
        if (!clip?.trim()) {
          setProblems([
            tr('Clipboard is empty or has no readable text.', 'Bộ nhớ tạm trống hoặc không có văn bản đọc được.'),
          ]);
          return;
        }
        const normalized = clip.replace(/\r\n?/g, '\n');
        if (autoPreview) {
          updateText(normalized);
          parseSnippet(normalized);
        } else {
          appendRaw(normalized);
        }
      })
      .catch(() => {
        if (mounted)
          setProblems([
            tr(
              'Could not read the clipboard. Paste with Ctrl+V / Cmd+V instead.',
              'Không đọc được bộ nhớ tạm. Hãy dán bằng Ctrl+V hoặc Cmd+V.',
            ),
          ]);
      })
      .finally(() => {
        readingClipboard = false;
      });
  };

  const handleBack = () => {
    if (!text()) {
      props.onBack();
      return;
    }
    setDiscard(true);
  };

  const inputActive = () => !review() && !discard() && !task.busy();
  const pasteEnabled = useInputEnabled(inputActive);

  usePaste(event => {
    if (!pasteEnabled() || event.defaultPrevented || event.propagationStopped) return;
    event.preventDefault();
    event.stopPropagation();
    const decoded = pasteDecoder.decode(event.bytes);
    if (decoded) appendRaw(decoded);
  });

  createKeybindings(
    {
      Select: {
        'select:cancel': handleBack,
        'select:accept': stroke => {
          if (stroke.shift || stroke.alt) {
            appendRaw('\n');
            return;
          }
          parseSnippet(text());
        },
      },
    },
    {
      isActive: inputActive,
      rawFirst: true,
      onKey: (input, key) => {
        if (key.eventType === 'release') return false;
        if (!key.ctrl && !key.meta && !key.super) {
          if (key.backspace || key.delete) {
            updateText(backspaceUnicode(text()));
            return true;
          }
          if (
            input &&
            !key.escape &&
            !key.return &&
            !key.tab &&
            !key.upArrow &&
            !key.downArrow &&
            !key.leftArrow &&
            !key.rightArrow
          ) {
            appendRaw(input);
            return true;
          }
        }
        return false;
      },
    },
  );

  createKeybindings(
    {},
    {
      isActive: inputActive,
      onKey: (input, key) => {
        if (key.eventType === 'release') return false;
        if (key.return) {
          if (key.shift || key.meta) {
            appendRaw('\n');
            return true;
          }
          parseSnippet(text());
          return true;
        }
        const lower = input.toLowerCase();
        if ((key.ctrl || key.super || key.meta) && lower === 'v') {
          pasteFromClipboard(false);
          return true;
        }
        if (key.ctrl && lower === 'y') {
          pasteFromClipboard(true);
          return true;
        }
        if (key.ctrl && lower === 'o' && props.onOpenManual) {
          props.onOpenManual('http');
          return true;
        }
        if (key.ctrl && lower === 'l' && props.onOpenManual) {
          props.onOpenManual('stdio');
          return true;
        }
        if (key.ctrl && lower === 'j') {
          appendRaw('\n');
          return true;
        }
        if (key.ctrl && lower === 'u') {
          updateText('');
          return true;
        }
        if (key.backspace || key.delete) {
          updateText(backspaceUnicode(text()));
          return true;
        }
        return false;
      },
    },
  );

  const detailNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (task.busy()) {
      return {
        text: task.cancelling() ? tr('Cancelling…', 'Đang hủy…') : tr('Reading setup…', 'Đang đọc cấu hình…'),
        tone: 'info',
        busy: true,
      };
    }
    if (problems().length > 0) {
      return {
        text: problems()[0]!,
        tone: 'warning',
      };
    }
    return undefined;
  });

  const detailLines = createMemo<string[]>(() => {
    const out: string[] = [];
    if (problems().length > 1) {
      out.push(...problems().slice(1, 3));
    }
    if (text()) {
      out.push(
        tr(
          `${lines().length} ${lines().length === 1 ? 'line' : 'lines'} entered${hasMaskedValues() ? ' · secrets masked' : ''} · Enter to preview · Ctrl+U clear`,
          `Đã nhập ${lines().length} dòng${hasMaskedValues() ? ' · đã che thông tin bí mật' : ''} · Enter xem trước · Ctrl+U xóa`,
        ),
      );
    } else {
      out.push(
        tr(
          'Supports https:// URLs, npx/uvx commands, and Claude/Cursor/OpenCode mcpServers JSON.',
          'Hỗ trợ URL https://, lệnh npx/uvx và JSON mcpServers từ Claude, Cursor hoặc OpenCode.',
        ),
      );
    }
    return out;
  });

  const secondaryFooter = createMemo<OpenDialogFooterAction[]>(() => [
    {
      id: 'clipboard',
      title: tr('clipboard', 'bộ nhớ tạm'),
      keybind: 'ctrl+y',
      disabled: task.busy(),
      onTrigger: () => pasteFromClipboard(true),
    },
    ...(props.onOpenManual
      ? [
          {
            id: 'manual-http',
            title: tr('http url', 'URL HTTP'),
            keybind: 'ctrl+o',
            disabled: task.busy(),
            onTrigger: () => props.onOpenManual!('http'),
          },
          {
            id: 'manual-stdio',
            title: tr('local cmd', 'lệnh cục bộ'),
            keybind: 'ctrl+l',
            disabled: task.busy(),
            onTrigger: () => props.onOpenManual!('stdio'),
          },
        ]
      : []),
  ]);

  const primaryFooter = createMemo<OpenDialogFooterAction[]>(() =>
    task.busy()
      ? [
          {
            id: 'busy',
            title: task.cancelling() ? tr('Cancelling…', 'Đang hủy…') : tr('Reading setup…', 'Đang đọc cấu hình…'),
            disabled: true,
          },
        ]
      : [
          {id: 'cancel', title: tr('back', 'quay lại'), keybind: 'esc', onTrigger: handleBack},
          {
            id: 'preview',
            title: tr('preview', 'xem trước'),
            keybind: 'enter',
            tone: 'accent',
            onTrigger: () => parseSnippet(text()),
          },
        ],
  );

  return (
    <Show
      when={!review()}
      fallback={
        <CandidateReview
          width={props.width}
          embedded={props.embedded}
          snapshot={props.snapshot}
          readClipboard={props.readClipboard}
          onSnapshot={props.onSnapshot}
          onAdded={props.onAdded}
          mode="paste"
          groups={[
            {
              items: candidates().map(candidate => ({
                candidate,
                alreadyConfigured:
                  props.snapshot?.servers.some(
                    server =>
                      server.name === candidate.name ||
                      (candidate.config.transport === 'http' && server.endpoint === candidate.config.url),
                  ) ?? false,
              })),
            },
          ]}
          problems={problems()}
          onBack={() => setReview(false)}
        />
      }
    >
      <Show
        when={!discard()}
        fallback={
          <DiscardForm
            width={props.width}
            embedded={props.embedded}
            title={tr('Discard pasted setup?', 'Bỏ cấu hình đã dán?')}
            keep={() => setDiscard(false)}
            discard={() => {
              setDiscard(false);
              updateText('');
              props.onBack();
            }}
          />
        }
      >
        <OpenDialogLayout
          width={props.width}
          embedded={props.embedded}
          header={
            <OpenDialogHeader
              title={tr('Paste MCP setup', 'Dán cấu hình MCP')}
              subtitle={tr('URL, command, or JSON', 'URL, lệnh hoặc JSON')}
              closeLabel={tr('esc back', 'esc quay lại')}
              width={props.width}
              isActive={!task.busy()}
              onClose={handleBack}
            />
          }
          detail={
            <OpenDialogDetailStrip lines={detailLines()} notice={detailNotice()} width={props.width} inset={inset()} />
          }
          footer={
            <OpenDialogFooter
              width={props.width}
              inset={inset()}
              isActive={!task.busy()}
              secondary={secondaryFooter()}
              primary={primaryFooter()}
            />
          }
        >
          <Box
            flexDirection="column"
            width="100%"
            minWidth={0}
            paddingTop={1}
            paddingLeft={inset()}
            paddingRight={inset()}
            gap={1}
          >
            <For
              each={wrapText(
                tr(
                  'Paste any MCP link, npx/uvx command, or mcpServers JSON snippet from a README:',
                  'Dán liên kết MCP, lệnh npx/uvx hoặc đoạn JSON mcpServers từ README:',
                ),
                contentWidth(),
              )}
            >
              {line => <Text color={theme.color('foregroundMuted')}>{line}</Text>}
            </For>

            <Box
              flexDirection="column"
              width="100%"
              minWidth={0}
              paddingLeft={2}
              paddingRight={2}
              paddingTop={1}
              paddingBottom={1}
              backgroundColor={theme.colors ? theme.color('backgroundPanel') : undefined}
            >
              <Show
                when={text().length > 0}
                fallback={
                  <Text color={theme.color('foregroundMuted')} wrap="truncate-end">
                    <Text color={ui.color('accent')}>{'▏'}</Text>
                    {tr('Paste URL, command, or JSON here…', 'Dán URL, lệnh hoặc JSON vào đây…')}
                  </Text>
                }
              >
                <Show when={previewLines().hiddenAbove > 0}>
                  <Text color={theme.color('foregroundSubtle')}>
                    {tr(
                      `… ${previewLines().hiddenAbove} earlier ${previewLines().hiddenAbove === 1 ? 'line' : 'lines'}`,
                      `… còn ${previewLines().hiddenAbove} dòng phía trên`,
                    )}
                  </Text>
                </Show>
                <For each={previewLines().items}>
                  {(line, idx) => (
                    <Text color={theme.color('foreground')} wrap="truncate-end">
                      {line || ' '}
                      <Show when={idx() === previewLines().items.length - 1}>
                        <Text color={ui.color('accent')}>{'▏'}</Text>
                      </Show>
                    </Text>
                  )}
                </For>
              </Show>
            </Box>
          </Box>
        </OpenDialogLayout>
      </Show>
    </Show>
  );
}
