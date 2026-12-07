/** @jsxImportSource @opentui/solid */
import {createSignal, createMemo, Show, Switch, Match} from 'solid-js';
import type {McpImportCandidate} from '@cosmew/sdk';
import {
  addCandidate,
  candidateFields,
  setupNameError,
  targetDescription,
  targetSummary,
  type CandidateDraft,
} from '../../../core/features/mcp-manager/setup';
import {useClient} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {Text, TextLine} from '../../ui';
import {maskSecretValue} from '../picker';
import type {SetupProps} from './paste';
import {
  SetupFrame,
  SetupMenu,
  SetupWarnings,
  setupError,
  toggleHint,
  useMcpInput,
  useSetupMenu,
  useSetupTask,
  type MenuRow,
} from './setup-ui';

interface Group {
  label?: string;
  items: {candidate: McpImportCandidate; alreadyConfigured: boolean}[];
  problems?: string[];
}

type Editing = {key: string | null; text: string};
type Stage = 'list' | 'preview' | 'confirm' | 'results' | 'discard';

export function CandidateReview(props: SetupProps & {mode: 'paste' | 'import'; groups: Group[]; problems?: string[]}) {
  const client = useClient();
  const theme = useTheme();
  const task = useSetupTask();
  const importing = props.mode === 'import';
  const groups = props.groups;
  const items = groups.flatMap(group => group.items);
  const checklist = importing || items.length > 1;
  const available = items.flatMap((item, index) => (!checklist || !item.alreadyConfigured ? [index] : []));
  const [checked, setChecked] = createSignal(new Set(available));
  const [drafts, setDrafts] = createSignal<CandidateDraft[]>(
    items.map(({candidate}) => ({
      candidate,
      name: candidate.name,
      edits: {},
    })),
  );
  const [stage, setStage] = createSignal<Stage>(checklist ? 'list' : 'preview');
  const [listCursor, setListCursor] = createSignal(groups[0]?.label && groups[0].items.length ? 1 : 0);
  const [cursor, setCursor] = createSignal(
    checklist ? 0 : 1 + candidateFields(drafts()[0]!).findIndex(field => field.required && !field.value.trim()),
  );
  const [reviewIndices, setReviewIndices] = createSignal<number[]>(checklist ? [] : [0]);
  const [card, setCard] = createSignal(0);
  const [editing, setEditing] = createSignal<Editing>();
  const [issue, setIssue] = createSignal('');
  const [results, setResults] = createSignal<{name: string; statusText?: string; error?: string}[]>([]);

  const activeIndex = () => reviewIndices()[card()]!;
  const activeDraft = () => drafts()[activeIndex()];
  const fields = () => (activeDraft() ? candidateFields(activeDraft()!) : []);
  const selected = () => [...checked()].sort((a, b) => a - b);
  const chosen = () => selected().map(index => drafts()[index]!);
  const taken = (index: number) => [
    ...(props.snapshot?.servers.map(server => server.name) ?? []),
    ...selected()
      .filter(other => other !== index)
      .map(other => drafts()[other]!.name),
  ];
  const nameIssue = (index: number) => setupNameError(drafts()[index]!.name, taken(index));
  const focusCard = (index: number) => {
    setCard(index);
    setEditing(undefined);
    setIssue('');
    const required = fields().findIndex(field => field.required && !field.value.trim());
    setCursor(required < 0 ? 0 : required + 1);
    setStage('preview');
  };

  const updateDraft = (change: (draft: CandidateDraft) => CandidateDraft) => {
    setDrafts(current => current.map((draft, index) => (index === activeIndex() ? change(draft) : draft)));
  };
  const closeList = () => {
    if (drafts().some(draft => draft.name !== draft.candidate.name || Object.keys(draft.edits).length)) {
      setDiscardCursor(0);
      setStage('discard');
    } else props.onBack();
  };
  const toggle = (index: number) => {
    if (!available.includes(index)) return;
    setIssue('');
    setChecked(previous => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const rows = createMemo<(MenuRow & {index?: number})[]>(() => {
    let index = 0;
    return groups.flatMap((group, groupIndex) => [
      ...(group.label ? [{id: `group-${groupIndex}`, label: group.label, muted: true}] : []),
      ...group.items.map(({alreadyConfigured}, rowIndex) => {
        const at = index++;
        const draft = drafts()[at]!;
        return {
          id: `${groupIndex}-${rowIndex}`,
          label: `${draft.name} · ${targetSummary(draft.candidate.config)}${alreadyConfigured ? ' · already added' : ''}`,
          prefix: checked().has(at) ? '[✔] ' : '[ ] ',
          muted: checklist && alreadyConfigured,
          index: at,
        };
      }),
      ...(group.problems ?? []).map((problem, problemIndex) => ({
        id: `problem-${groupIndex}-${problemIndex}`,
        label: `⚠ ${problem}`,
        muted: true,
      })),
    ]);
  });
  const startReview = () => {
    const indices = selected();
    if (!indices.length) {
      setIssue('Select at least one server.');
      return;
    }
    const review = importing
      ? indices.filter(index => nameIssue(index) || candidateFields(drafts()[index]!).some(field => field.required))
      : indices;
    setReviewIndices(review);
    if (review.length) focusCard(0);
    else {
      setIssue('');
      setCursor(0);
      setStage('confirm');
    }
  };
  const listActive = () => stage() === 'list';
  useSetupMenu(rows, listCursor, setListCursor, closeList, listActive, startReview);
  createKeybindings(
    {},
    {
      isActive: listActive,
      onKey: (input, key) => {
        if (key.ctrl || key.meta || key.super || key.eventType === 'release') return;
        if (input === ' ' || key.leftArrow || key.rightArrow) {
          const index = rows()[listCursor()]?.index;
          if (index !== undefined) toggle(index);
          return true;
        }
        if (input === 'a') {
          setChecked(previous => new Set(previous.size === available.length ? [] : available));
          setIssue('');
          return true;
        }
      },
    },
  );

  const finishCard = () => {
    const error = nameIssue(activeIndex());
    if (error) {
      setCursor(0);
      setIssue(error);
      return;
    }
    const missing = fields().findIndex(field => field.required && !field.value.trim());
    if (missing >= 0) {
      setCursor(missing + 1);
      setIssue(`${fields()[missing]!.key} needs a value before continuing.`);
      return;
    }
    if (card() + 1 < reviewIndices().length) focusCard(card() + 1);
    else {
      setIssue('');
      setCursor(0);
      setStage('confirm');
    }
  };

  const previewRows = createMemo<MenuRow[]>(() => [
    {
      id: 'name',
      label: `Name: ${activeDraft()?.name || '«empty»'}`,
      choose: () => {
        setIssue('');
        setEditing({key: null, text: activeDraft()!.name});
      },
    },
    ...fields().map(field => {
      const missing = field.required && !field.value.trim();
      const value = field.value.length > 92 ? field.value.slice(0, 91) + '…' : field.value;
      const label = `${field.key}: ${missing ? 'required' : field.shellRef ? `from your shell: $${field.shellRef}` : field.secret ? '••• · saved in your system keychain' : value || '«empty»'}`;
      return {
        id: `field-${field.key}`,
        label,
        content: missing ? () => <Text color={theme.color('warning')}>{label}</Text> : undefined,
        choose: () => {
          setIssue('');
          setEditing({key: field.key, text: field.preview ? '' : field.value});
        },
      };
    }),
    {
      id: 'continue',
      label: card() + 1 < reviewIndices().length ? 'Next tool' : 'Review and confirm',
      choose: finishCard,
    },
  ]);
  const previewBack = () => {
    setIssue('');
    if (card() > 0) focusCard(card() - 1);
    else if (checklist) setStage('list');
    else closeList();
  };
  useSetupMenu(previewRows, cursor, setCursor, previewBack, () => stage() === 'preview' && !editing());
  const editField = () => fields().find(field => field.key === editing()?.key);
  const finishEdit = () => {
    const edit = editing()!;
    if (edit.key === null) {
      const error = setupNameError(edit.text, taken(activeIndex()));
      if (error) return void setIssue(error);
      updateDraft(draft => ({...draft, name: edit.text}));
    } else {
      const field = editField();
      if (field?.required && !edit.text.trim()) return void setIssue(`${edit.key} needs a value.`);
      if (!field?.preview || edit.text) {
        const key = edit.key;
        updateDraft(draft => ({...draft, edits: {...draft.edits, [key]: edit.text}}));
      }
    }
    setIssue('');
    setEditing(undefined);
  };
  const [discardEdit, setDiscardEdit] = createSignal(false);
  const [discardCursor, setDiscardCursor] = createSignal(0);
  useMcpInput({
    value: () => editing()?.text ?? '',
    onInput: text => {
      setEditing(edit => edit && {...edit, text});
      setIssue('');
    },
    active: () => stage() === 'preview' && !!editing() && !discardEdit(),
    submit: finishEdit,
    back: () => {
      const edit = editing()!;
      const original = edit.key === null ? activeDraft()!.name : editField()?.preview ? '' : (editField()?.value ?? '');
      if (edit.text !== original) {
        setDiscardCursor(0);
        setDiscardEdit(true);
      } else setEditing(undefined);
    },
  });
  const discardRows = (): MenuRow[] => [
    {
      id: 'keep',
      label: 'Keep editing',
      choose: () => (discardEdit() ? setDiscardEdit(false) : setStage(checklist ? 'list' : 'preview')),
    },
    {
      id: 'discard',
      label: 'Discard draft',
      choose: () => {
        if (discardEdit()) {
          setDiscardEdit(false);
          setEditing(undefined);
          setIssue('');
        } else props.onBack();
      },
    },
  ];
  useSetupMenu(
    discardRows,
    discardCursor,
    setDiscardCursor,
    () => discardRows()[0]!.choose!(),
    () => discardEdit() || stage() === 'discard',
  );

  const confirmBack = () => {
    setIssue('');
    if (reviewIndices().length) focusCard(reviewIndices().length - 1);
    else setStage('list');
  };
  const confirmText = () => {
    const draftsList = chosen();
    const actions = draftsList.map(draft => addCandidate(draft, {connectImmediately: true}));
    const secrets = draftsList
      .flatMap(candidateFields)
      .filter(field => field.preview || (field.edited && field.secret && !field.shellRef && field.value.trim())).length;
    if (!importing && actions.length === 1) {
      const {name, config} = actions[0]!;
      const target = targetDescription(config, true);
      const summary =
        config.transport === 'stdio'
          ? `Add '${name}'. ${target} Runs on your computer when connected.`
          : `Add '${name}'. ${target} Connects online — nothing runs on your computer.`;
      return `${summary}${secrets ? ' Your secret goes to your system keychain.' : ''}`;
    }
    const local = actions.filter(action => action.config.transport === 'stdio').length;
    const operation = importing ? 'Import' : 'Add';
    return `${operation} ${actions.length} ${actions.length === 1 ? 'server' : 'servers'}. ${local ? (actions.length === 1 ? '1 runs a local command when connected.' : `${local} ${local === 1 ? 'runs' : 'run'} local commands when connected.`) : 'Nothing runs on your computer.'}${secrets ? ` ${secrets} ${secrets === 1 ? 'secret goes' : 'secrets go'} to your system keychain.` : ''}`;
  };
  const save = (connectImmediately: boolean) => {
    const actions = chosen().map(draft => addCandidate(draft, {connectImmediately}));
    setIssue('');
    task.run(async (signal, owner) => {
      const outcomes: {name: string; statusText?: string; error?: string}[] = [];
      let latest = props.snapshot;
      for (const action of actions) {
        if (owner.aborted) return;
        if (signal.aborted) {
          outcomes.push({name: action.name, error: 'Skipped after cancellation.'});
          continue;
        }
        try {
          const result = await client.manageMcp(action, signal);
          if (owner.aborted) return;
          latest = result.snapshot;
          props.onSnapshot(latest);
          const added = latest.servers.find(server => server.name === action.name);
          const statusText = !connectImmediately
            ? 'saved (off)'
            : added?.connection === 'connected'
              ? `connected (${added.toolCount} tools)`
              : added?.connection === 'needs-auth' || added?.auth.state === 'needs-login'
                ? 'needs sign-in (open in Installed)'
                : 'added';
          outcomes.push({name: action.name, statusText});
        } catch (error) {
          if (owner.aborted) return;
          if (signal.aborted) {
            const current = await client.mcpManager().catch(() => undefined);
            if (owner.aborted) return;
            if (current) {
              latest = current;
              props.onSnapshot(current);
            }
            outcomes.push({
              name: action.name,
              ...(current?.servers.some(server => server.name === action.name)
                ? {statusText: 'saved'}
                : {error: 'Save cancelled. Check your Installed list before retrying.'}),
            });
          } else outcomes.push({name: action.name, error: setupError(error, 'Could not add this MCP.')});
        }
      }
      if (owner.aborted) return;
      if (outcomes.length === 1) {
        const outcome = outcomes[0]!;
        if (outcome.error) return void setIssue(outcome.error);
        const added = latest?.servers.find(server => server.name === outcome.name);
        if (added) return props.onAdded(added, {connectAttempted: connectImmediately});
      }
      setResults(outcomes);
      setCursor(0);
      setStage('results');
    });
  };
  const confirmRows = (): MenuRow[] => [
    {
      id: 'save-connect',
      label: task.busy()
        ? task.cancelling()
          ? '◌ Cancelling…'
          : '◌ Adding & connecting…'
        : importing
          ? 'Import & Connect'
          : 'Add & Connect',
      choose: () => save(true),
    },
    {
      id: 'save-only',
      label: 'Save without connecting',
      choose: () => save(false),
    },
    {id: 'back', label: 'Back to review', choose: confirmBack},
  ];
  useSetupMenu(confirmRows, cursor, setCursor, confirmBack, () => stage() === 'confirm' && !task.busy());

  const resultRows = () =>
    results().map(({name, statusText, error}) => ({
      id: name,
      label: error
        ? `✘ ${name} · ${error.length > 116 ? error.slice(0, 115) + '…' : error}`
        : `✔ ${name} · ${statusText ?? 'added'}`,
      muted: Boolean(error),
    }));
  const resultDetail = () => {
    const error = results()[cursor()]?.error;
    if (error && error.length > 116) return error;
  };
  useSetupMenu(resultRows, cursor, setCursor, props.onBack, () => stage() === 'results', props.onBack);

  return (
    <Show
      when={!discardEdit() && stage() !== 'discard'}
      fallback={
        <SetupFrame
          width={props.width}
          title="Discard these changes?"
          options={
            <SetupMenu rows={discardRows()} cursor={discardCursor()} setCursor={setDiscardCursor} width={props.width} />
          }
        />
      }
    >
      <Switch>
        <Match when={stage() === 'list'}>
          <SetupFrame
            width={props.width}
            title={importing ? 'Import MCP tools' : 'Choose MCP tools'}
            hint={toggleHint}
            body={
              <>
                <TextLine>{`${checked().size} selected · a all/none · ←/→ toggle`}</TextLine>
                <SetupWarnings problems={issue() ? [issue()] : (props.problems ?? [])} />
              </>
            }
            options={
              <SetupMenu
                rows={rows()}
                cursor={listCursor()}
                setCursor={setListCursor}
                width={props.width}
                reserve={issue() || props.problems?.length ? 4 : 2}
              />
            }
          />
        </Match>
        <Match when={stage() === 'preview'}>
          <Show
            when={editing()}
            fallback={
              <SetupFrame
                width={props.width}
                title={`Preview ${activeDraft()!.name || 'MCP'}${reviewIndices().length > 1 ? ` · ${card() + 1}/${reviewIndices().length}` : ''}`}
                body={
                  <>
                    <TextLine>{targetDescription(activeDraft()!.candidate.config)}</TextLine>
                    <Show when={fields().length}>
                      <TextLine color={theme.color('foregroundMuted')}>
                        {activeDraft()!.candidate.config.transport === 'http'
                          ? 'API keys & headers'
                          : 'API keys & settings'}
                      </TextLine>
                    </Show>
                    <SetupWarnings
                      problems={[
                        ...(issue() ? [issue()] : nameIssue(activeIndex()) ? [nameIssue(activeIndex())!] : []),
                        ...(props.problems ?? []).filter(problem => !problem.includes(': enter a value for ')),
                        ...(activeDraft()!.candidate.config.transport === 'http' &&
                        (activeDraft()!.candidate.config as {url: string}).url.includes('?')
                          ? ['The URL includes query parameters. Cosmew saves them with the URL.']
                          : []),
                      ]}
                    />
                  </>
                }
                options={
                  <SetupMenu
                    rows={previewRows()}
                    cursor={cursor()}
                    setCursor={setCursor}
                    width={props.width}
                    reserve={props.width < 56 ? 6 : 7}
                  />
                }
              />
            }
          >
            {edit => (
              <SetupFrame
                width={props.width}
                title={edit().key === null ? 'Edit display name' : `Enter ${edit().key}`}
                hint="Enter keep · Esc back"
                body={
                  <>
                    <TextLine>{`❯ ${edit().key === null ? edit().text : maskSecretValue(edit().text)}▏`}</TextLine>
                    <Show when={editField()?.secret}>
                      <TextLine>
                        {'Saved securely in your system keychain. Or type ${VAR} to read from your shell.'}
                      </TextLine>
                    </Show>
                    <TextLine color={theme.color('foregroundMuted')}>Ctrl+U clears the field.</TextLine>
                    <SetupWarnings problems={issue() ? [issue()] : []} />
                  </>
                }
              />
            )}
          </Show>
        </Match>
        <Match when={stage() === 'confirm'}>
          <SetupFrame
            width={props.width}
            title={importing ? 'Confirm import' : 'Confirm setup'}
            body={
              <>
                <TextLine>{confirmText()}</TextLine>
                <SetupWarnings problems={issue() ? [issue()] : []} />
              </>
            }
            options={
              <SetupMenu
                rows={confirmRows()}
                cursor={cursor()}
                setCursor={setCursor}
                width={props.width}
                active={!task.busy()}
              />
            }
          />
        </Match>
        <Match when={stage() === 'results'}>
          <SetupFrame
            width={props.width}
            title={importing ? 'Import results' : 'Setup results'}
            hint="Enter done · Esc back"
            body={<SetupWarnings problems={resultDetail() ? [resultDetail()!] : []} />}
            options={
              <SetupMenu
                rows={resultRows()}
                cursor={cursor()}
                setCursor={setCursor}
                width={props.width}
                reserve={resultDetail() ? 5 : 0}
              />
            }
          />
        </Match>
      </Switch>
    </Show>
  );
}
