import {createMemo, createSignal} from 'solid-js';
import {addCandidate, candidateFields, setupNameError, type CandidateDraft} from '../setup';
import {useClient} from '../../../contexts/client';
import {useTranslateText} from '../../../contexts/ui-language';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import {setupError, useSetupTask} from '../views/setup-ui';
import type {ReviewGroup, SetupProps} from '../types';
import {
  buildReviewConfirmLines,
  buildReviewConfirmNotice,
  buildReviewConfirmOptions,
  buildReviewListOptions,
  buildReviewPreviewDetailLines,
  buildReviewPreviewOptions,
  buildReviewResultOptions,
  formatReviewAbortedOutcome,
  formatReviewSavedStatus,
  type ReviewOutcome,
} from '../views/review-helpers';

export interface CandidateReviewProps extends SetupProps {
  mode: 'paste' | 'import';
  groups: ReviewGroup[];
  problems?: string[];
}

export type ReviewEditing = {key: string | null; text: string};
export type ReviewStage = 'list' | 'preview' | 'confirm' | 'results' | 'discard';

export function useCandidateReview(props: CandidateReviewProps) {
  const tr = useTranslateText();
  const client = useClient();
  const task = useSetupTask();
  const importing = props.mode === 'import';
  const groups = props.groups;
  const items = groups.flatMap(group => group.items);
  const checklist = importing || items.length > 1;
  const available = items.flatMap((item, index) => (!checklist || !item.alreadyConfigured ? [index] : []));
  const [checked, setChecked] = createSignal(new Set(available));
  const [drafts, setDrafts] = createSignal<CandidateDraft[]>(
    items.map(({candidate}) => ({candidate, name: candidate.name, edits: {}})),
  );
  const [stage, setStage] = createSignal<ReviewStage>(checklist ? 'list' : 'preview');
  const [reviewIndices, setReviewIndices] = createSignal<number[]>(checklist ? [] : [0]);
  const [card, setCard] = createSignal(0);
  const [editing, setEditing] = createSignal<ReviewEditing>();
  const [discardEdit, setDiscardEdit] = createSignal(false);
  const [issue, setIssue] = createSignal('');
  const [results, setResults] = createSignal<ReviewOutcome[]>([]);

  const activeIndex = () => reviewIndices()[card()] ?? 0;
  const activeDraft = () => drafts()[activeIndex()];
  const fields = () => (activeDraft() ? candidateFields(activeDraft()!) : []);
  const selected = () => [...checked()].sort((a, b) => a - b);
  const chosen = () =>
    selected().flatMap(index => {
      const draft = drafts()[index];
      return draft ? [draft] : [];
    });
  const taken = (index: number) => [
    ...(props.snapshot?.servers.map(server => server.name) ?? []),
    ...selected()
      .filter(other => other !== index)
      .flatMap(other => {
        const draft = drafts()[other];
        return draft ? [draft.name] : [];
      }),
  ];
  const nameIssue = (index: number) => {
    const draft = drafts()[index];
    return draft ? setupNameError(draft.name, taken(index), tr) : undefined;
  };

  const focusCard = (index: number) => {
    setCard(index);
    setEditing(undefined);
    setIssue('');
    setStage('preview');
  };

  const updateDraft = (change: (draft: CandidateDraft) => CandidateDraft) => {
    setDrafts(current => current.map((draft, index) => (index === activeIndex() ? change(draft) : draft)));
  };

  const closeList = () => {
    if (drafts().some(draft => draft.name !== draft.candidate.name || Object.keys(draft.edits).length)) {
      setStage('discard');
    } else {
      props.onBack();
    }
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

  const toggleAll = () => {
    setChecked(previous => new Set(previous.size === available.length ? [] : available));
    setIssue('');
  };

  const startReview = () => {
    const indices = selected();
    if (!indices.length) {
      setIssue(tr('Select at least one server.', 'Chọn ít nhất một máy chủ.'));
      return;
    }
    const review = importing
      ? indices.filter(index => {
          const draft = drafts()[index];
          return Boolean(draft && (nameIssue(index) || candidateFields(draft).some(field => field.required)));
        })
      : indices;
    setReviewIndices(review);
    if (review.length) {
      focusCard(0);
    } else {
      setIssue('');
      setStage('confirm');
    }
  };

  const finishCard = () => {
    const error = nameIssue(activeIndex());
    if (error) {
      setIssue(error);
      return;
    }
    const missing = fields().find(field => field.required && !field.value.trim());
    if (missing) {
      setIssue(
        tr(`${missing.key} needs a value before continuing.`, `Nhập giá trị cho ${missing.key} trước khi tiếp tục.`),
      );
      return;
    }
    if (card() + 1 < reviewIndices().length) focusCard(card() + 1);
    else {
      setIssue('');
      setStage('confirm');
    }
  };

  const previewBack = () => {
    setIssue('');
    if (card() > 0) focusCard(card() - 1);
    else if (checklist) setStage('list');
    else closeList();
  };

  const editField = () => fields().find(field => field.key === editing()?.key);
  const finishEdit = (raw: string) => {
    const edit = editing();
    if (!edit) return;
    if (edit.key === null) {
      const error = setupNameError(raw, taken(activeIndex()), tr);
      if (error) {
        setIssue(error);
        return;
      }
      updateDraft(draft => ({...draft, name: raw}));
    } else {
      const field = editField();
      if (field?.required && !raw.trim()) {
        setIssue(tr(`${edit.key} needs a value.`, `Nhập giá trị cho ${edit.key}.`));
        return;
      }
      if (!field?.preview || raw) {
        const key = edit.key;
        updateDraft(draft => ({...draft, edits: {...draft.edits, [key]: raw}}));
      }
    }
    setIssue('');
    setEditing(undefined);
  };

  const cancelEdit = () => {
    const edit = editing();
    if (!edit) return;
    const original =
      edit.key === null ? (activeDraft()?.name ?? '') : editField()?.preview ? '' : (editField()?.value ?? '');
    if (edit.text !== original) {
      setDiscardEdit(true);
    } else {
      setIssue('');
      setEditing(undefined);
    }
  };

  const confirmBack = () => {
    setIssue('');
    if (reviewIndices().length) focusCard(reviewIndices().length - 1);
    else setStage('list');
  };

  const save = (connectImmediately: boolean) => {
    const actions = chosen().map(draft => addCandidate(draft, {connectImmediately}));
    setIssue('');
    task.run(async (signal, owner) => {
      const outcomes: ReviewOutcome[] = [];
      let latest = props.snapshot;
      for (const action of actions) {
        if (owner.aborted) return;
        if (signal.aborted) {
          outcomes.push({name: action.name, error: tr('Skipped after cancellation.', 'Đã bỏ qua sau khi hủy.')});
          continue;
        }
        try {
          const result = await client.manageMcp(action, signal);
          if (owner.aborted) return;
          latest = result.snapshot;
          props.onSnapshot(latest);
          const added = latest.servers.find(server => server.name === action.name);
          outcomes.push({name: action.name, statusText: formatReviewSavedStatus(added, connectImmediately, tr)});
        } catch (error) {
          if (owner.aborted) return;
          if (signal.aborted) {
            const current = await client.mcpManager().catch(() => undefined);
            if (owner.aborted) return;
            if (current) {
              latest = current;
              props.onSnapshot(current);
            }
            outcomes.push(
              formatReviewAbortedOutcome(
                action.name,
                Boolean(current?.servers.some(server => server.name === action.name)),
                tr,
              ),
            );
          } else {
            outcomes.push({
              name: action.name,
              error: setupError(error, tr('Could not add this MCP.', 'Không thêm được máy chủ MCP này.')),
            });
          }
        }
      }
      if (owner.aborted) return;
      if (outcomes.length === 1) {
        const outcome = outcomes[0]!;
        if (outcome.error) {
          setIssue(outcome.error);
          return;
        }
        const added = latest?.servers.find(server => server.name === outcome.name);
        if (added) {
          props.onAdded(added, {connectAttempted: connectImmediately});
          return;
        }
      }
      setResults(outcomes);
      setStage('results');
    });
  };

  const listOptions = createMemo(() =>
    buildReviewListOptions({groups, drafts: drafts(), checked: checked(), checklist, tr, onSelect: startReview}),
  );
  const groupProblems = createMemo(() => [...(props.problems ?? []), ...groups.flatMap(g => g.problems ?? [])]);
  const previewOptions = createMemo(() =>
    buildReviewPreviewOptions({
      draft: activeDraft(),
      nameErr: nameIssue(activeIndex()),
      hasMoreCards: card() + 1 < reviewIndices().length,
      tr,
      onEditName: currentName => {
        setIssue('');
        setEditing({key: null, text: currentName});
      },
      onEditField: (key, text) => {
        setIssue('');
        setEditing({key, text});
      },
      onContinue: finishCard,
    }),
  );
  const confirmLines = createMemo(() => buildReviewConfirmLines(chosen(), importing, tr));
  const confirmOptions = createMemo(() =>
    buildReviewConfirmOptions({
      importing,
      tr,
      onSaveConnect: () => save(true),
      onSaveOnly: () => save(false),
      onBack: confirmBack,
    }),
  );
  const resultOptions = createMemo(() => buildReviewResultOptions(results(), tr, () => props.onBack()));
  const previewDetailLines = createMemo(() => buildReviewPreviewDetailLines(activeDraft(), props.problems, tr));
  const previewNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    const err = issue() || (activeDraft() ? nameIssue(activeIndex()) : undefined);
    return err ? {text: err, tone: 'warning'} : undefined;
  });
  const confirmNotice = createMemo(() => buildReviewConfirmNotice(task.busy(), task.cancelling(), issue(), tr));

  return {
    tr,
    task,
    importing,
    items,
    checklist,
    available,
    checked,
    stage,
    setStage,
    reviewIndices,
    card,
    editing,
    setEditing,
    discardEdit,
    setDiscardEdit,
    issue,
    setIssue,
    activeDraft,
    editField,
    listOptions,
    groupProblems,
    previewOptions,
    confirmLines,
    confirmOptions,
    resultOptions,
    previewDetailLines,
    previewNotice,
    confirmNotice,
    closeList,
    toggle,
    toggleAll,
    finishCard,
    previewBack,
    finishEdit,
    cancelEdit,
    confirmBack,
  };
}
