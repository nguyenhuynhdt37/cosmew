import type {McpTranslate} from '../copy';
import {addCandidate, candidateFields, targetDescription, targetSummary, type CandidateDraft} from '../setup';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog-types';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {ReviewGroup} from '../types';

export type ReviewOutcome = {name: string; statusText?: string; error?: string};

export function buildReviewListOptions(opts: {
  groups: readonly ReviewGroup[];
  drafts: readonly CandidateDraft[];
  checked: ReadonlySet<number>;
  checklist: boolean;
  tr: McpTranslate;
  onSelect: () => void;
}): readonly OpenDialogSelectOption<number>[] {
  const {tr} = opts;
  let at = 0;
  const out: OpenDialogSelectOption<number>[] = [];
  for (let g = 0; g < opts.groups.length; g++) {
    const group = opts.groups[g]!;
    for (let r = 0; r < group.items.length; r++) {
      const index = at++;
      const {alreadyConfigured} = group.items[r]!;
      const draft = opts.drafts[index];
      if (!draft) continue;
      const isChecked = opts.checked.has(index);
      out.push({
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
        disabled: opts.checklist && alreadyConfigured,
        detail: [
          `${draft.name} · ${targetDescription(draft.candidate.config, false, tr)}`,
          ...(group.problems ?? []).map(p => `⚠ ${p}`),
        ],
        onSelect: opts.onSelect,
      });
    }
  }
  return out;
}

export function buildReviewPreviewOptions(opts: {
  draft: CandidateDraft | undefined;
  nameErr: string | undefined;
  hasMoreCards: boolean;
  tr: McpTranslate;
  onEditName: (currentName: string) => void;
  onEditField: (key: string, initialText: string) => void;
  onContinue: () => void;
}): readonly OpenDialogSelectOption<string>[] {
  const {draft, tr} = opts;
  if (!draft) return [];
  const fields = candidateFields(draft);
  const fieldOpts: OpenDialogSelectOption<string>[] = fields.map(field => {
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
      footer: missing ? tr('Required !', 'Bắt buộc !') : field.secret ? tr('Keychain', 'Kho khóa') : tr('Edit', 'Sửa'),
      footerTone: missing ? ('warning' as const) : field.secret ? ('success' as const) : ('dim' as const),
      onSelect: () => opts.onEditField(field.key, field.preview ? '' : field.value),
    };
  });
  return [
    {
      id: 'name',
      value: 'name',
      title: tr(`Name: ${draft.name || '«empty»'}`, `Tên: ${draft.name || '«trống»'}`),
      description: tr('Display name in Cosmew', 'Tên hiển thị trong Cosmew'),
      category: tr('Server', 'Máy chủ'),
      footer: opts.nameErr ? tr('Invalid !', 'Không hợp lệ !') : tr('Edit', 'Sửa'),
      footerTone: opts.nameErr ? 'error' : 'dim',
      onSelect: () => opts.onEditName(draft.name),
    },
    ...fieldOpts,
    {
      id: 'continue',
      value: 'continue',
      title: opts.hasMoreCards
        ? tr('Next server', 'Máy chủ tiếp theo')
        : tr('Review & confirm', 'Kiểm tra và xác nhận'),
      description: tr('Proceed to final confirmation', 'Chuyển đến bước xác nhận cuối'),
      category: tr('Action', 'Thao tác'),
      footer: tr('Continue →', 'Tiếp tục →'),
      footerTone: 'accent',
      onSelect: opts.onContinue,
    },
  ];
}

export function buildReviewConfirmLines(
  draftsList: readonly CandidateDraft[],
  importing: boolean,
  tr: McpTranslate,
): string[] {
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
}

export function buildReviewPreviewDetailLines(
  draft: CandidateDraft | undefined,
  problems: readonly string[] | undefined,
  tr: McpTranslate,
): string[] {
  if (!draft) return [];
  const lines = [targetDescription(draft.candidate.config, false, tr)];
  const extraProblems = (problems ?? []).filter(problem => !problem.includes(': enter a value for '));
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
}

export function buildReviewConfirmOptions(opts: {
  importing: boolean;
  tr: McpTranslate;
  onSaveConnect: () => void;
  onSaveOnly: () => void;
  onBack: () => void;
}): readonly OpenDialogSelectOption<string>[] {
  const {tr} = opts;
  return [
    {
      value: 'save-connect',
      title: opts.importing ? tr('Import & Connect', 'Nhập và kết nối') : tr('Add & Connect', 'Thêm và kết nối'),
      description: tr('Save configuration and connect immediately', 'Lưu cấu hình và kết nối ngay'),
      footer: tr('Recommended', 'Khuyên dùng'),
      footerTone: 'success',
      onSelect: opts.onSaveConnect,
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
      onSelect: opts.onSaveOnly,
    },
    {
      value: 'back',
      title: tr('Back to review', 'Quay lại bước kiểm tra'),
      description: tr('Adjust names, env variables, or selection', 'Chỉnh tên, biến môi trường hoặc lựa chọn'),
      onSelect: opts.onBack,
    },
  ];
}

export function buildReviewResultOptions(
  results: readonly ReviewOutcome[],
  tr: McpTranslate,
  onDone: () => void,
): readonly OpenDialogSelectOption<string>[] {
  return results.map(({name, statusText, error}) => ({
    id: `res:${name}`,
    value: name,
    title: name,
    description: error ?? statusText ?? tr('added', 'đã thêm'),
    footer: error ? tr('Failed !', 'Thất bại !') : tr('Saved ✓', 'Đã lưu ✓'),
    footerTone: error ? ('error' as const) : ('success' as const),
    detail: error ? [error] : [`${name} · ${statusText ?? 'added'}`],
    onSelect: onDone,
  }));
}

export function formatReviewSavedStatus(
  added: {connection: string; toolCount: number; auth: {state: string}} | undefined,
  connectImmediately: boolean,
  tr: McpTranslate,
): string {
  if (!connectImmediately) return tr('saved (off)', 'đã lưu (tắt)');
  if (added?.connection === 'connected') {
    return tr(`connected (${added.toolCount} tools)`, `đã kết nối (${added.toolCount} công cụ)`);
  }
  if (added?.connection === 'needs-auth' || added?.auth.state === 'needs-login') {
    return tr('needs sign-in (open in Installed)', 'cần đăng nhập (mở trong tab Đã cài)');
  }
  return 'added';
}

export function formatReviewAbortedOutcome(name: string, savedOnHost: boolean, tr: McpTranslate): ReviewOutcome {
  return {
    name,
    ...(savedOnHost
      ? {statusText: 'saved'}
      : {
          error: tr(
            'Save cancelled. Check your Installed list before retrying.',
            'Đã hủy lưu. Kiểm tra tab Đã cài trước khi thử lại.',
          ),
        }),
  };
}

export function buildReviewConfirmNotice(
  busy: boolean,
  cancelling: boolean,
  issue: string,
  tr: McpTranslate,
): OpenDialogStatusNotice | undefined {
  if (busy) {
    return {
      text: cancelling ? tr('Cancelling…', 'Đang hủy…') : tr('Adding & connecting…', 'Đang thêm và kết nối…'),
      tone: 'info',
      busy: true,
    };
  }
  return issue ? {text: issue, tone: 'error'} : undefined;
}
