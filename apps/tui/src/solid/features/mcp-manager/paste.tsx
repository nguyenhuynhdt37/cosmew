/** @jsxImportSource @opentui/solid */
import {createSignal, For, onMount, Show} from 'solid-js';
import type {McpImportCandidate, McpManagedServer, McpManagerSnapshot} from '@cosmew/sdk';
import {readClipboardText} from '../../../clipboard';
import {maskPasteSnippetLine} from '../../../core/features/mcp-manager/setup';
import {useClient} from '../../contexts/client';
import {createKeybindings, useKeymap} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {Box, Text, TextLine, safeText} from '../../ui';
import {CandidateReview} from './review';
import {
  SetupFrame,
  SetupMenu,
  SetupWarnings,
  setupError,
  useMcpInput,
  useSetupMenu,
  useSetupTask,
  type MenuRow,
} from './setup-ui';

export interface SetupProps {
  width: number;
  snapshot: McpManagerSnapshot | undefined;
  onSnapshot: (snapshot: McpManagerSnapshot) => void;
  onAdded: (server: McpManagedServer, options?: {connectAttempted?: boolean}) => void;
  onBack: () => void;
}

export function PasteSetup(
  props: SetupProps & {
    initialSnippet?: string;
    autoParse?: boolean;
    embedded?: boolean;
    draftText?: () => string;
    onDraftTextChange?: (value: string) => void;
    onOpenManual?: (transport: 'http' | 'stdio') => void;
    onOpenReview?: (candidates: McpImportCandidate[], problems: string[]) => void;
    onOpenDiscard?: () => void;
    onReviewChange?: (inReview: boolean) => void;
    onDraftChange?: (hasDraft: boolean) => void;
  },
) {
  const client = useClient();
  const theme = useTheme();
  const task = useSetupTask();
  const [localText, setLocalText] = createSignal(props.initialSnippet ?? '');
  const text = () => (props.draftText ? props.draftText() : localText());
  const [problems, setProblems] = createSignal<string[]>([]);
  const [candidates, setCandidates] = createSignal<McpImportCandidate[]>([]);
  const [review, setReview] = createSignal(false);
  const [discard, setDiscard] = createSignal(false);
  const [cursor, setCursor] = createSignal(0);
  const [actionIndex, setActionIndex] = createSignal(-1);

  const lines = () => text().split('\n');
  const maskedLines = () => lines().map(line => maskPasteSnippetLine(safeText(line)));
  const previewText = () =>
    maskedLines()
      .slice(-3)
      .map(item => item.text)
      .join('\n  ');
  const hasMaskedValues = () => maskedLines().some(item => item.masked);

  const updateText = (value: string) => {
    if (props.onDraftTextChange) props.onDraftTextChange(value);
    else setLocalText(value);
    setProblems([]);
    props.onDraftChange?.(Boolean(value));
  };

  const parseSnippet = (snippetText: string) => {
    if (!snippetText.trim()) {
      setProblems(['Paste a link, npx/uvx command, or JSON snippet from the tool’s README first.']);
      return;
    }
    setProblems([]);
    task.run(async (signal, owner) => {
      try {
        const result = await client.manageMcp({type: 'parse', text: snippetText}, signal);
        if (signal.aborted) return;
        setProblems(result.problems ?? []);
        if (result.candidates?.length) {
          if (props.embedded && props.onOpenReview) {
            props.onOpenReview(result.candidates, result.problems ?? []);
          } else {
            setCandidates(result.candidates);
            setReview(true);
            props.onReviewChange?.(true);
          }
        } else if (!result.problems?.length) {
          setProblems(['No MCP tools were found in that text. Check the link, command, or JSON and try again.']);
        }
      } catch (error) {
        if (!signal.aborted) setProblems([setupError(error, 'Could not read that setup text. Try pasting it again.')]);
      } finally {
        if (signal.aborted && !owner.aborted) setProblems(['Preview cancelled. Your draft is still here.']);
      }
    });
  };

  onMount(() => {
    props.onDraftChange?.(Boolean(text()));
    if (props.autoParse && props.initialSnippet?.trim()) {
      parseSnippet(props.initialSnippet);
    }
  });

  const pasteFromClipboard = () => {
    void readClipboardText()
      .then(clip => {
        if (!clip?.trim()) {
          setProblems(['Clipboard is empty or has no readable text.']);
          return;
        }
        const normalized = clip.replace(/\r\n?/g, '\n');
        updateText(normalized);
        parseSnippet(normalized);
      })
      .catch(() => setProblems(['Could not read the clipboard. Paste with Ctrl+V / Cmd+V instead.']));
  };

  const quickButtons = (): Array<{id: string; label: string; onClick: () => void}> => [
    ...(text().trim() ? [{id: 'preview', label: 'Preview & Connect', onClick: () => parseSnippet(text())}] : []),
    {id: 'clip', label: 'Paste from clipboard', onClick: pasteFromClipboard},
    ...(props.onOpenManual
      ? [
          {id: 'manual-http', label: 'Form: Online URL', onClick: () => props.onOpenManual!('http')},
          {id: 'manual-stdio', label: 'Form: Local command', onClick: () => props.onOpenManual!('stdio')},
        ]
      : []),
  ];

  const inputFocused = () => !review() && !discard() && !task.busy() && actionIndex() < 0;
  const actionsFocused = () => !review() && !discard() && !task.busy() && actionIndex() >= 0;

  useMcpInput({
    value: text,
    onInput: updateText,
    active: inputFocused,
    multiline: true,
    submit: () => parseSnippet(text()),
    back: () => {
      if (!text()) return props.onBack();
      if (props.embedded && props.onOpenDiscard) return props.onOpenDiscard();
      setCursor(0);
      setDiscard(true);
    },
  });

  createKeybindings(
    {},
    {
      isActive: () => !review() && !discard() && !task.busy(),
      onKey: (_text, key) => {
        if (key.eventType === 'release') return;
        const buttons = quickButtons();
        if (!buttons.length) return;
        if (key.downArrow && actionIndex() < 0) {
          setActionIndex(0);
          return true;
        }
        if (actionIndex() >= 0) {
          if (key.upArrow) {
            setActionIndex(-1);
            return true;
          }
          if (key.leftArrow) {
            setActionIndex(idx => (idx <= 0 ? buttons.length - 1 : idx - 1));
            return true;
          }
          if (key.rightArrow) {
            setActionIndex(idx => (idx + 1) % buttons.length);
            return true;
          }
        }
      },
    },
  );

  useKeymap(
    {
      previous: () => setActionIndex(-1),
      submit: () => quickButtons()[actionIndex()]?.onClick(),
      close: () => setActionIndex(-1),
    },
    {isActive: actionsFocused},
  );

  const discardRows: MenuRow[] = [
    {
      id: 'keep',
      label: 'Keep editing',
      choose: () => {
        setDiscard(false);
      },
    },
    {
      id: 'discard',
      label: 'Discard draft',
      choose: () => {
        props.onDraftChange?.(false);
        props.onBack();
      },
    },
  ];
  useSetupMenu(
    () => discardRows,
    cursor,
    setCursor,
    () => {
      setDiscard(false);
    },
    discard,
  );

  const pasteContent = () => (
    <Box flexDirection="column" minWidth={0}>
      <TextLine>Paste any MCP link, command (npx …, uvx …), or JSON config from a README:</TextLine>
      <Box
        borderStyle="round"
        borderColor={actionIndex() < 0 ? theme.color('accent') : theme.color('foregroundMuted')}
        width={Math.max(20, props.width - 6)}
        paddingX={1}
        minWidth={0}
        onMouseDown={() => setActionIndex(-1)}
      >
        <Text wrap="wrap">
          {text()
            ? `❯ ${previewText()}${actionIndex() < 0 ? '▏' : ''}`
            : `❯ Paste URL, command, or JSON here… ${actionIndex() < 0 ? '▏' : ''}`}
        </Text>
      </Box>
      <Show when={text()}>
        <TextLine color={theme.color('foregroundMuted')}>
          {`${lines().length} ${lines().length === 1 ? 'line' : 'lines'} entered${hasMaskedValues() ? ' · secrets masked' : ''} · Enter to preview`}
        </TextLine>
      </Show>
      <Show when={quickButtons().length}>
        <Box flexWrap="wrap" marginTop={1}>
          <For each={quickButtons()}>
            {(btn, index) => {
              const selected = () => actionIndex() === index();
              const isPrimary = () => index() === 0 && Boolean(text().trim());
              return (
                <Box
                  marginLeft={index() ? 1 : 0}
                  onMouseDown={() => {
                    if (task.busy()) return;
                    setActionIndex(index());
                    btn.onClick();
                  }}
                >
                  <Text
                    bold={selected() || isPrimary()}
                    inverse={selected()}
                    color={
                      isPrimary() ? theme.color('success') : selected() ? theme.color('accent') : theme.color('info')
                    }
                  >
                    {`[${btn.label}]`}
                  </Text>
                </Box>
              );
            }}
          </For>
        </Box>
      </Show>
      <Show when={task.busy()}>
        <TextLine color={theme.color('info')}>{task.cancelling() ? '◌ Cancelling…' : '◌ Reading setup…'}</TextLine>
      </Show>
      <SetupWarnings problems={problems()} />
    </Box>
  );

  return (
    <Show
      when={review()}
      fallback={
        <Show
          when={discard()}
          fallback={
            <Show when={!props.embedded} fallback={pasteContent()}>
              <SetupFrame
                width={props.width}
                title="Add MCP tool"
                reviewArrows
                hint="Enter preview · ↓ actions · Esc back"
                body={pasteContent()}
              />
            </Show>
          }
        >
          <SetupFrame
            width={props.width}
            title="Discard pasted setup?"
            options={<SetupMenu rows={discardRows} cursor={cursor()} setCursor={setCursor} width={props.width} />}
          />
        </Show>
      }
    >
      <CandidateReview
        {...props}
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
        onBack={() => {
          setReview(false);
          props.onReviewChange?.(false);
        }}
      />
    </Show>
  );
}
