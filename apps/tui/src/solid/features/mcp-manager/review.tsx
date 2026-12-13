/** @jsxImportSource @opentui/solid */
import {useTranslateText} from '../../contexts/ui-language';
import {createMemo, createSignal, Match, Show, Switch} from 'solid-js';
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
import {OpenDialogPrompt, OpenDialogSelect, type OpenDialogSelectOption, type OpenDialogStatusNotice} from '../../ui';
import {isSensitiveEnvName} from './env-editor';
import type {SetupProps} from './setup-types';
import {DiscardForm, setupError, useSetupTask} from './setup-ui';

export interface ReviewGroup {
  label?: string;
  items: {candidate: McpImportCandidate; alreadyConfigured: boolean}[];
  problems?: string[];
}

type Editing = {key: string | null; text: string};
type Stage = 'list' | 'preview' | 'confirm' | 'results' | 'discard';

export function CandidateReview(
  props: SetupProps & {mode: 'paste' | 'import'; groups: ReviewGroup[]; problems?: string[]},
) {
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
    items.map(({candidate}) => ({
      candidate,
      name: candidate.name,
      edits: {},
    })),
  );
  const [stage, setStage] = createSignal<Stage>(checklist ? 'list' : 'preview');
  const [reviewIndices, setReviewIndices] = createSignal<number[]>(checklist ? [] : [0]);
  const [card, setCard] = createSignal(0);
  const [editing, setEditing] = createSignal<Editing>();
  const [discardEdit, setDiscardEdit] = createSignal(false);
  const [issue, setIssue] = createSignal('');
  const [results, setResults] = createSignal<{name: string; statusText?: string; error?: string}[]>([]);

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

  const listOptions = createMemo<readonly OpenDialogSelectOption<number>[]>(() => {
    let at = 0;
    const opts: OpenDialogSelectOption<number>[] = [];
    for (let g = 0; g < groups.length; g++) {
      const group = groups[g]!;
      for (let r = 0; r < group.items.length; r++) {
        const index = at++;
        const {alreadyConfigured} = group.items[r]!;
        const draft = drafts()[index];
        if (!draft) continue;
        const isChecked = checked().has(index);
        opts.push({
          id: `cand:${g}:${r}`,
          value: index,
          category: group.label,
          title: `${isChecked ? '[✓]' : '[ ]'} ${draft.name}`,
          description: targetSummary(draft.candidate.config, tr),
          footer: alreadyConfigured
            ? tr('Already added', 'Đã thêm')
            : isChecked
              ? tr('Selected', 'Đã chọn')
              : tr('Skipped', 'Đã bỏ qua'),
          footerTone: alreadyConfigured ? 'dim' : isChecked ? 'success' : 'dim',
          disabled: checklist && alreadyConfigured,
          detail: [
            `${draft.name} · ${targetDescription(draft.candidate.config, false, tr)}`,
            ...(group.problems ?? []).map(p => `⚠ ${p}`),
          ],
          onSelect: () => startReview(),
        });
      }
    }
    return opts;
  });

  const groupProblems = createMemo(() => [...(props.problems ?? []), ...groups.flatMap(g => g.problems ?? [])]);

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
    if (card() + 1 < reviewIndices().length) {
      focusCard(card() + 1);
    } else {
      setIssue('');
      setStage('confirm');
    }
  };

  const previewOptions = createMemo<readonly OpenDialogSelectOption<string>[]>(() => {
    const draft = activeDraft();
    if (!draft) return [];
    const nameErr = nameIssue(activeIndex());
    const fieldOpts: OpenDialogSelectOption<string>[] = fields().map(field => {
      const missing = field.required && !field.value.trim();
      const value = field.value.length > 92 ? field.value.slice(0, 91) + '…' : field.value;
      const desc = missing
        ? 'required'
        : field.shellRef
          ? tr(`from your shell: $${field.shellRef}`, `từ shell: $${field.shellRef}`)
          : field.secret
            ? tr('••• · saved in your system keychain', '••• · đã lưu trong kho khóa hệ thống')
            : value || '«empty»';
      return {
        id: `field:${field.key}`,
        value: `field:${field.key}`,
        title: field.key,
        description: desc,
        category:
          draft.candidate.config.transport === 'http'
            ? tr('API keys & headers', 'Khóa API và tiêu đề HTTP')
            : tr('API keys & settings', 'Khóa API và thiết lập'),
        footer: missing
          ? tr('Required !', 'Bắt buộc !')
          : field.secret
            ? tr('Keychain', 'Kho khóa')
            : tr('Edit', 'Sửa'),
        footerTone: missing ? ('warning' as const) : field.secret ? ('success' as const) : ('dim' as const),
        onSelect: () => {
          setIssue('');
          setEditing({key: field.key, text: field.preview ? '' : field.value});
        },
      };
    });
    return [
      {
        id: 'name',
        value: 'name',
        title: tr(`Name: ${draft.name || '«empty»'}`, `Tên: ${draft.name || '«trống»'}`),
        description: tr('Display name in Cosmew', 'Tên hiển thị trong Cosmew'),
        category: tr('Server', 'Máy chủ'),
        footer: nameErr ? tr('Invalid !', 'Không hợp lệ !') : tr('Edit', 'Sửa'),
        footerTone: nameErr ? 'error' : 'dim',
        onSelect: () => {
          setIssue('');
          setEditing({key: null, text: draft.name});
        },
      },
      ...fieldOpts,
      {
        id: 'continue',
        value: 'continue',
        title:
          card() + 1 < reviewIndices().length
            ? tr('Next server', 'Máy chủ tiếp theo')
            : tr('Review & confirm', 'Kiểm tra và xác nhận'),
        description: tr('Proceed to final confirmation', 'Chuyển đến bước xác nhận cuối'),
        category: tr('Action', 'Thao tác'),
        footer: tr('Continue →', 'Tiếp tục →'),
        footerTone: 'accent',
        onSelect: finishCard,
      },
    ];
  });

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

  const confirmLines = createMemo<string[]>(() => {
    const draftsList = chosen();
    const actions = draftsList.map(draft => addCandidate(draft, {connectImmediately: true}));
    const secrets = draftsList
      .flatMap(candidateFields)
      .filter(field => field.preview || (field.edited && field.secret && !field.shellRef && field.value.trim())).length;
    if (!importing && actions.length === 1) {
      const {name, config} = actions[0]!;
      const target = targetDescription(config, true, tr);
      const lines = [
        tr(`Add '${name}'. ${target}`, `Thêm '${name}'. ${target}`),
        config.transport === 'stdio'
          ? tr('Runs on your computer when connected.', 'Chạy trên máy này khi kết nối.')
          : tr(
              'Connects online — nothing runs on your computer.',
              'Kết nối trực tuyến, không chạy chương trình trên máy này.',
            ),
      ];
      if (secrets)
        lines.push(
          tr('Your secret goes to your system keychain.', 'Giá trị bí mật sẽ được lưu trong kho khóa hệ thống.'),
        );
      return lines;
    }
    const local = actions.filter(action => action.config.transport === 'stdio').length;
    const operation = importing ? tr('Import', 'Nhập') : tr('Add', 'Thêm');
    const lines = [
      `${operation} ${actions.length} ${actions.length === 1 ? 'server' : 'servers'}. ${local ? (actions.length === 1 ? tr('1 runs a local command when connected.', '1 máy chủ sẽ chạy lệnh cục bộ khi kết nối.') : tr(`${local} ${local === 1 ? 'runs' : 'run'} local commands when connected.`, `${local} máy chủ sẽ chạy lệnh cục bộ khi kết nối.`)) : tr('Nothing runs on your computer.', 'Không có chương trình nào chạy trên máy này.')}`,
    ];
    if (secrets) {
      lines.push(
        tr(
          `${secrets} ${secrets === 1 ? 'secret goes' : 'secrets go'} to your system keychain.`,
          `${secrets} giá trị bí mật sẽ được lưu trong kho khóa hệ thống.`,
        ),
      );
    }
    return lines;
  });

  const save = (connectImmediately: boolean) => {
    const actions = chosen().map(draft => addCandidate(draft, {connectImmediately}));
    setIssue('');
    task.run(async (signal, owner) => {
      const outcomes: {name: string; statusText?: string; error?: string}[] = [];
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
          const statusText = !connectImmediately
            ? tr('saved (off)', 'đã lưu (tắt)')
            : added?.connection === 'connected'
              ? tr(`connected (${added.toolCount} tools)`, `đã kết nối (${added.toolCount} công cụ)`)
              : added?.connection === 'needs-auth' || added?.auth.state === 'needs-login'
                ? tr('needs sign-in (open in Installed)', 'cần đăng nhập (mở trong tab Đã cài)')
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
                : {
                    error: tr(
                      'Save cancelled. Check your Installed list before retrying.',
                      'Đã hủy lưu. Kiểm tra tab Đã cài trước khi thử lại.',
                    ),
                  }),
            });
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

  const confirmOptions = createMemo<readonly OpenDialogSelectOption<string>[]>(() => [
    {
      value: 'save-connect',
      title: importing ? tr('Import & Connect', 'Nhập và kết nối') : tr('Add & Connect', 'Thêm và kết nối'),
      description: tr('Save configuration and connect immediately', 'Lưu cấu hình và kết nối ngay'),
      footer: tr('Recommended', 'Khuyên dùng'),
      footerTone: 'success',
      onSelect: () => save(true),
    },
    {
      value: 'save-only',
      title: tr('Save without connecting', 'Lưu và kết nối sau'),
      description: tr(
        'Save disabled until you press Space to connect',
        'Lưu cấu hình ở trạng thái tắt. Nhấn Space để kết nối sau.',
      ),
      footer: tr('Off', 'Tắt'),
      footerTone: 'dim',
      onSelect: () => save(false),
    },
    {
      value: 'back',
      title: tr('Back to review', 'Quay lại bước kiểm tra'),
      description: tr('Adjust names, env variables, or selection', 'Chỉnh tên, biến môi trường hoặc lựa chọn'),
      onSelect: confirmBack,
    },
  ]);

  const resultOptions = createMemo<readonly OpenDialogSelectOption<string>[]>(() =>
    results().map(({name, statusText, error}) => ({
      id: `res:${name}`,
      value: name,
      title: name,
      description: error ?? statusText ?? tr('added', 'đã thêm'),
      footer: error ? tr('Failed !', 'Thất bại !') : tr('Saved ✓', 'Đã lưu ✓'),
      footerTone: error ? ('error' as const) : ('success' as const),
      detail: error ? [error] : [`${name} · ${statusText ?? 'added'}`],
      onSelect: () => props.onBack(),
    })),
  );

  const previewDetailLines = createMemo<string[]>(() => {
    const draft = activeDraft();
    if (!draft) return [];
    const lines = [targetDescription(draft.candidate.config, false, tr)];
    const extraProblems = (props.problems ?? []).filter(problem => !problem.includes(': enter a value for '));
    if (extraProblems.length) lines.push(`⚠ ${extraProblems[0]}`);
    if (draft.candidate.config.transport === 'http' && (draft.candidate.config as {url: string}).url.includes('?')) {
      lines.push(
        tr(
          'The URL includes query parameters. Cosmew saves them with the URL.',
          'URL có tham số truy vấn. Cosmew lưu các tham số này cùng URL.',
        ),
      );
    }
    return lines;
  });

  const previewNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    const err = issue() || (activeDraft() ? nameIssue(activeIndex()) : undefined);
    return err ? {text: err, tone: 'warning'} : undefined;
  });

  const confirmNotice = createMemo<OpenDialogStatusNotice | undefined>(() => {
    if (task.busy()) {
      return {
        text: task.cancelling() ? tr('Cancelling…', 'Đang hủy…') : tr('Adding & connecting…', 'Đang thêm và kết nối…'),
        tone: 'info',
        busy: true,
      };
    }
    return issue() ? {text: issue(), tone: 'error'} : undefined;
  });

  return (
    <Show
      when={!discardEdit() && stage() !== 'discard'}
      fallback={
        <DiscardForm
          width={props.width}
          embedded={props.embedded}
          title={tr('Discard these changes?', 'Bỏ các thay đổi này?')}
          keep={() => {
            if (discardEdit()) setDiscardEdit(false);
            else setStage(checklist ? 'list' : 'preview');
          }}
          discard={() => {
            if (discardEdit()) {
              setDiscardEdit(false);
              setEditing(undefined);
              setIssue('');
            } else {
              props.onBack();
            }
          }}
        />
      }
    >
      <Switch>
        <Match when={stage() === 'list'}>
          <OpenDialogSelect
            width={props.width}
            embedded={props.embedded}
            filterable={false}
            title={
              importing ? tr('Import MCP servers', 'Nhập máy chủ MCP') : tr('Choose MCP servers', 'Chọn máy chủ MCP')
            }
            subtitle={tr(`${checked().size} selected`, `Đã chọn ${checked().size}`)}
            closeLabel={tr('esc back', 'esc quay lại')}
            options={listOptions()}
            spaceMode="always"
            spaceLabel={opt =>
              opt && !opt.disabled
                ? checked().has(opt.value)
                  ? tr('unselect', 'bỏ chọn')
                  : tr('select', 'chọn')
                : undefined
            }
            onSpace={opt => toggle(opt.value)}
            selectLabel={items.length > 0 ? tr('continue', 'tiếp tục') : undefined}
            emptyText={
              groupProblems().length > 0
                ? tr(
                    'No importable MCP servers found in this file. See diagnostics below.',
                    'Tệp này không có máy chủ MCP có thể nhập. Xem chẩn đoán bên dưới.',
                  )
                : tr('No importable MCP servers found.', 'Không tìm thấy máy chủ MCP có thể nhập.')
            }
            notice={issue() ? {text: issue(), tone: 'warning'} : undefined}
            detailLines={active => {
              if (items.length === 0) {
                return groupProblems().length > 0
                  ? groupProblems()
                      .slice(0, 3)
                      .map(problem => `⚠ ${problem}`)
                  : [
                      tr(
                        'No servers detected in this configuration file. Press Esc to go back.',
                        'Không tìm thấy máy chủ trong tệp cấu hình này. Nhấn Esc để quay lại.',
                      ),
                    ];
              }
              const lines = [
                tr(
                  `${checked().size} selected · Space toggle · Ctrl+A all/none`,
                  `Đã chọn ${checked().size} · Space đổi chọn · Ctrl+A chọn hoặc bỏ tất cả`,
                ),
              ];
              if (active?.detail) {
                const detail = typeof active.detail === 'string' ? [active.detail] : active.detail;
                if (detail[0]) lines.push(detail[0]);
              }
              if (groupProblems().length > 0) lines.push(`⚠ ${groupProblems()[0]}`);
              return lines;
            }}
            keybinds={[
              {
                id: 'toggle-all',
                chord: 'ctrl+a',
                title: tr('all/none', 'chọn hoặc bỏ tất cả'),
                disabled: available.length === 0,
                onTrigger: toggleAll,
              },
            ]}
            onClose={closeList}
          />
        </Match>

        <Match when={stage() === 'preview'}>
          <Show
            when={editing()}
            fallback={
              <OpenDialogSelect
                width={props.width}
                embedded={props.embedded}
                filterable={false}
                title={`${tr('Preview', 'Xem trước')} ${activeDraft()?.name || 'MCP'}${reviewIndices().length > 1 ? ` · ${card() + 1}/${reviewIndices().length}` : ''}`}
                closeLabel={tr('esc back', 'esc quay lại')}
                options={previewOptions()}
                notice={previewNotice()}
                detailLines={() => previewDetailLines()}
                keybinds={[
                  {
                    id: 'continue',
                    chord: 'ctrl+s',
                    title: tr('confirm', 'xác nhận'),
                    onTrigger: finishCard,
                  },
                ]}
                onClose={previewBack}
              />
            }
          >
            {edit => {
              const isSecret = () => {
                const k = edit().key;
                if (k === null) return false;
                return Boolean(editField()?.secret || isSensitiveEnvName(k));
              };
              return (
                <OpenDialogPrompt
                  width={props.width}
                  embedded={props.embedded}
                  title={
                    edit().key === null
                      ? tr('Edit display name', 'Sửa tên hiển thị')
                      : tr(`Enter ${edit().key}`, `Nhập ${edit().key}`)
                  }
                  description={
                    isSecret()
                      ? tr(
                          'Saved securely in your system keychain. Or type ${VAR} to read from your shell.',
                          'Giá trị được lưu trong kho khóa hệ thống. Nhập ${VAR} để đọc từ shell.',
                        )
                      : edit().key === null
                        ? tr(
                            'Use 1–32 letters, digits, hyphens, or single underscores.',
                            'Dùng 1–32 chữ cái, chữ số, dấu gạch ngang hoặc gạch dưới đơn.',
                          )
                        : tr(
                            'Enter a configuration value or ${VAR} to read from your shell.',
                            'Nhập giá trị cấu hình hoặc ${VAR} để đọc từ shell.',
                          )
                  }
                  initialValue={edit().text}
                  masked={isSecret()}
                  submitLabel={tr('Keep', 'Giữ')}
                  error={issue() || undefined}
                  readClipboard={props.readClipboard}
                  onChange={next => {
                    setEditing(cur => (cur ? {...cur, text: next} : cur));
                    setIssue('');
                  }}
                  onConfirm={finishEdit}
                  onCancel={cancelEdit}
                />
              );
            }}
          </Show>
        </Match>

        <Match when={stage() === 'confirm'}>
          <OpenDialogSelect
            width={props.width}
            embedded={props.embedded}
            filterable={false}
            title={importing ? tr('Confirm import', 'Xác nhận nhập') : tr('Confirm setup', 'Xác nhận thiết lập')}
            closeLabel={tr('esc back', 'esc quay lại')}
            options={confirmOptions()}
            notice={confirmNotice()}
            detailLines={() => confirmLines()}
            isActive={!task.busy()}
            onClose={confirmBack}
          />
        </Match>

        <Match when={stage() === 'results'}>
          <OpenDialogSelect
            width={props.width}
            embedded={props.embedded}
            filterable={false}
            title={importing ? tr('Import results', 'Kết quả nhập') : tr('Setup results', 'Kết quả thiết lập')}
            selectLabel={tr('done', 'xong')}
            closeLabel={tr('esc done', 'esc xong')}
            options={resultOptions()}
            onClose={props.onBack}
          />
        </Match>
      </Switch>
    </Show>
  );
}
