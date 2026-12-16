import {usePaste} from '@opentui/solid';
import {createMemo, createSignal, onCleanup, onMount} from 'solid-js';
import type {McpImportCandidate} from '@cosmew/sdk';
import {readClipboardText} from '../../../platform/clipboard/main';
import {useClient} from '../../../contexts/client';
import {useInputEnabled} from '../../../contexts/input-scope';
import {createKeybindings} from '../../../contexts/keymap';
import {useTranslateText} from '../../../contexts/ui-language';
import {backspaceUnicode} from '../../../ui/input/use-filterable-list';
import {openDialogInset} from '../../../ui/dialog/open-dialog';
import {setupError, useSetupTask} from '../hooks/use-setup-task';
import type {SetupProps} from '../types';
import {
  buildPasteDetailLines,
  buildPasteDetailNotice,
  buildPastePreviewLines,
  buildPastePrimaryFooter,
  buildPasteSecondaryFooter,
} from './paste-helpers';

export interface PasteSetupProps extends SetupProps {
  initialSnippet?: string;
  autoParse?: boolean;
  draftText?: () => string;
  onDraftTextChange?: (value: string) => void;
  onOpenManual?: (transport: 'http' | 'stdio') => void;
  onOpenReview?: (candidates: McpImportCandidate[], problems: string[]) => void;
}

const pasteDecoder = new TextDecoder();
const MAX_SNIPPET_LENGTH = 64 * 1024;

export function usePasteSetup(props: PasteSetupProps) {
  const tr = useTranslateText();
  const client = useClient();
  const task = useSetupTask();
  const [localText, setLocalText] = createSignal(props.initialSnippet ?? '');
  const text = () => (props.draftText ? props.draftText() : localText());
  const [problems, setProblems] = createSignal<string[]>([]);
  const [candidates, setCandidates] = createSignal<McpImportCandidate[]>([]);
  const [review, setReview] = createSignal(false);
  const [discard, setDiscard] = createSignal(false);

  const inset = () => openDialogInset(props.width);
  const contentWidth = () => Math.max(16, props.width - inset() * 2);
  const previewLines = createMemo(() => buildPastePreviewLines(text()));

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

  const detailNotice = createMemo(() =>
    buildPasteDetailNotice({busy: task.busy(), cancelling: task.cancelling(), problems: problems(), tr}),
  );
  const detailLines = createMemo(() =>
    buildPasteDetailLines({
      text: text(),
      lineCount: previewLines().lines.length,
      hasMaskedValues: previewLines().hasMaskedValues,
      problems: problems(),
      tr,
    }),
  );
  const secondaryFooter = createMemo(() =>
    buildPasteSecondaryFooter({
      busy: task.busy(),
      hasManual: Boolean(props.onOpenManual),
      tr,
      onClipboard: () => pasteFromClipboard(true),
      onManualHttp: () => props.onOpenManual?.('http'),
      onManualStdio: () => props.onOpenManual?.('stdio'),
    }),
  );
  const primaryFooter = createMemo(() =>
    buildPastePrimaryFooter({
      busy: task.busy(),
      cancelling: task.cancelling(),
      tr,
      onCancel: handleBack,
      onPreview: () => parseSnippet(text()),
    }),
  );

  return {
    tr,
    task,
    text,
    problems,
    candidates,
    review,
    setReview,
    discard,
    setDiscard,
    inset,
    contentWidth,
    previewLines,
    updateText,
    handleBack,
    detailNotice,
    detailLines,
    secondaryFooter,
    primaryFooter,
  };
}
