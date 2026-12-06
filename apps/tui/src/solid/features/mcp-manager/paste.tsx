/** @jsxImportSource @opentui/solid */
import {createSignal, Show} from 'solid-js';
import type {McpImportCandidate, McpManagedServer, McpManagerSnapshot} from '@cosmew/sdk';
import {maskPasteSnippetLine} from '../../../core/features/mcp-manager/setup';
import {useClient} from '../../contexts/client';
import {safeText, TextLine} from '../../ui';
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
  onAdded: (server: McpManagedServer) => void;
  onBack: () => void;
}

export function PasteSetup(props: SetupProps) {
  const client = useClient();
  const task = useSetupTask();
  const [text, setText] = createSignal('');
  const [problems, setProblems] = createSignal<string[]>([]);
  const [candidates, setCandidates] = createSignal<McpImportCandidate[]>([]);
  const [review, setReview] = createSignal(false);
  const [discard, setDiscard] = createSignal(false);
  const [cursor, setCursor] = createSignal(0);

  const lines = () => text().split('\n');
  const maskedLines = () => lines().map(line => maskPasteSnippetLine(safeText(line)));
  const previewText = () =>
    maskedLines()
      .slice(-3)
      .map(item => item.text)
      .join('\n  ');
  const hasMaskedValues = () => maskedLines().some(item => item.masked);
  const submit = () => {
    if (!text().trim()) {
      setProblems(['Paste a link, command or setup snippet first.']);
      return;
    }
    setProblems([]);
    task.run(async (signal, owner) => {
      try {
        const result = await client.manageMcp({type: 'parse', text: text()}, signal);
        if (signal.aborted) return;
        setProblems(result.problems ?? []);
        if (result.candidates?.length) {
          setCandidates(result.candidates);
          setReview(true);
        } else if (!result.problems?.length) {
          setProblems(['No MCP servers were found in this setup snippet.']);
        }
      } catch (error) {
        if (!signal.aborted)
          setProblems([setupError(error, 'Could not read this setup snippet. Try pasting it again.')]);
      } finally {
        if (signal.aborted && !owner.aborted) setProblems(['Preview cancelled. Your pasted setup is still here.']);
      }
    });
  };
  useMcpInput({
    value: text,
    onInput: value => {
      setText(value);
      setProblems([]);
    },
    active: () => !review() && !discard() && !task.busy(),
    multiline: true,
    submit,
    back: () => {
      if (!text()) return props.onBack();
      setCursor(0);
      setDiscard(true);
    },
  });
  const discardRows: MenuRow[] = [
    {id: 'keep', label: 'Keep editing', choose: () => setDiscard(false)},
    {id: 'discard', label: 'Discard draft', choose: props.onBack},
  ];
  useSetupMenu(
    () => discardRows,
    cursor,
    setCursor,
    () => setDiscard(false),
    discard,
  );
  return (
    <Show
      when={review()}
      fallback={
        <Show
          when={discard()}
          fallback={
            <SetupFrame
              width={props.width}
              title="Paste MCP setup"
              reviewArrows
              hint="Enter preview · Esc back"
              body={
                <>
                  <TextLine>
                    Paste a URL, a command (npx …, uvx …, docker …), or the JSON from the server’s README.
                  </TextLine>
                  <TextLine>{text() ? `❯ ${previewText()}▏` : '❯ Paste here ▏'}</TextLine>
                  <Show when={text()}>
                    <TextLine>
                      {`${lines().length} ${lines().length === 1 ? 'line' : 'lines'} entered${hasMaskedValues() ? ' · sensitive values masked' : ''}`}
                    </TextLine>
                  </Show>
                  <Show when={task.busy()}>
                    <TextLine>{task.cancelling() ? '◌ Cancelling…' : '◌ Reading setup…'}</TextLine>
                  </Show>
                  <SetupWarnings problems={problems()} />
                </>
              }
            />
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
        onBack={() => setReview(false)}
      />
    </Show>
  );
}
