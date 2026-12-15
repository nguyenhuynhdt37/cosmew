/** @jsxImportSource @opentui/solid */
import {Match, Show, Switch} from 'solid-js';
import {OpenDialogPrompt} from '../../../ui/dialog/open-dialog-prompt';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {isSensitiveEnvName} from '../form/env-helpers';
import {DiscardForm} from './setup-ui';
import {useCandidateReview, type CandidateReviewProps} from '../hooks/use-candidate-review';

export function CandidateReview(props: CandidateReviewProps) {
  const r = useCandidateReview(props);

  return (
    <Show
      when={!r.discardEdit() && r.stage() !== 'discard'}
      fallback={
        <DiscardForm
          width={props.width}
          embedded={props.embedded}
          title={r.tr('Discard these changes?', 'Bỏ các thay đổi này?')}
          keep={() => {
            if (r.discardEdit()) r.setDiscardEdit(false);
            else r.setStage(r.checklist ? 'list' : 'preview');
          }}
          discard={() => {
            if (r.discardEdit()) {
              r.setDiscardEdit(false);
              r.setEditing(undefined);
              r.setIssue('');
            } else {
              props.onBack();
            }
          }}
        />
      }
    >
      <Switch>
        <Match when={r.stage() === 'list'}>
          <OpenDialogSelect
            width={props.width}
            embedded={props.embedded}
            filterable={false}
            title={
              r.importing
                ? r.tr('Import MCP servers', 'Nhập máy chủ MCP')
                : r.tr('Choose MCP servers', 'Chọn máy chủ MCP')
            }
            subtitle={r.tr(`${r.checked().size} selected`, `Đã chọn ${r.checked().size}`)}
            closeLabel={r.tr('esc back', 'esc quay lại')}
            options={r.listOptions()}
            spaceMode="always"
            spaceLabel={opt =>
              opt && !opt.disabled
                ? r.checked().has(opt.value)
                  ? r.tr('unselect', 'bỏ chọn')
                  : r.tr('select', 'chọn')
                : undefined
            }
            onSpace={opt => r.toggle(opt.value)}
            selectLabel={r.items.length > 0 ? r.tr('continue', 'tiếp tục') : undefined}
            emptyText={
              r.groupProblems().length > 0
                ? r.tr(
                    'No importable MCP servers found in this file. See diagnostics below.',
                    'Tệp này không có máy chủ MCP có thể nhập. Xem chẩn đoán bên dưới.',
                  )
                : r.tr('No importable MCP servers found.', 'Không tìm thấy máy chủ MCP có thể nhập.')
            }
            notice={r.issue() ? {text: r.issue(), tone: 'warning'} : undefined}
            detailLines={active => {
              if (r.items.length === 0) {
                return r.groupProblems().length > 0
                  ? r
                      .groupProblems()
                      .slice(0, 3)
                      .map(problem => `⚠ ${problem}`)
                  : [
                      r.tr(
                        'No servers detected in this configuration file. Press Esc to go back.',
                        'Không tìm thấy máy chủ trong tệp cấu hình này. Nhấn Esc để quay lại.',
                      ),
                    ];
              }
              const lines = [
                r.tr(
                  `${r.checked().size} selected · Space toggle · Ctrl+A all/none`,
                  `Đã chọn ${r.checked().size} · Space đổi chọn · Ctrl+A chọn hoặc bỏ tất cả`,
                ),
              ];
              if (active?.detail) {
                const detail = typeof active.detail === 'string' ? [active.detail] : active.detail;
                if (detail[0]) lines.push(detail[0]);
              }
              if (r.groupProblems().length > 0) lines.push(`⚠ ${r.groupProblems()[0]}`);
              return lines;
            }}
            keybinds={[
              {
                id: 'toggle-all',
                chord: 'ctrl+a',
                title: r.tr('all/none', 'chọn hoặc bỏ tất cả'),
                disabled: r.available.length === 0,
                onTrigger: r.toggleAll,
              },
            ]}
            onClose={r.closeList}
          />
        </Match>

        <Match when={r.stage() === 'preview'}>
          <Show
            when={r.editing()}
            fallback={
              <OpenDialogSelect
                width={props.width}
                embedded={props.embedded}
                filterable={false}
                title={`${r.tr('Preview', 'Xem trước')} ${r.activeDraft()?.name || 'MCP'}${r.reviewIndices().length > 1 ? ` · ${r.card() + 1}/${r.reviewIndices().length}` : ''}`}
                closeLabel={r.tr('esc back', 'esc quay lại')}
                options={r.previewOptions()}
                notice={r.previewNotice()}
                detailLines={() => r.previewDetailLines()}
                keybinds={[
                  {
                    id: 'continue',
                    chord: 'ctrl+s',
                    title: r.tr('confirm', 'xác nhận'),
                    onTrigger: r.finishCard,
                  },
                ]}
                onClose={r.previewBack}
              />
            }
          >
            {edit => {
              const isSecret = () => {
                const k = edit().key;
                if (k === null) return false;
                return Boolean(r.editField()?.secret || isSensitiveEnvName(k));
              };
              return (
                <OpenDialogPrompt
                  width={props.width}
                  embedded={props.embedded}
                  title={
                    edit().key === null
                      ? r.tr('Edit display name', 'Sửa tên hiển thị')
                      : r.tr(`Enter ${edit().key}`, `Nhập ${edit().key}`)
                  }
                  description={
                    isSecret()
                      ? r.tr(
                          'Saved securely in your system keychain. Or type ${VAR} to read from your shell.',
                          'Giá trị được lưu trong kho khóa hệ thống. Nhập ${VAR} để đọc từ shell.',
                        )
                      : edit().key === null
                        ? r.tr(
                            'Use 1–32 letters, digits, hyphens, or single underscores.',
                            'Dùng 1–32 chữ cái, chữ số, dấu gạch ngang hoặc gạch dưới đơn.',
                          )
                        : r.tr(
                            'Enter a configuration value or ${VAR} to read from your shell.',
                            'Nhập giá trị cấu hình hoặc ${VAR} để đọc từ shell.',
                          )
                  }
                  initialValue={edit().text}
                  masked={isSecret()}
                  submitLabel={r.tr('Keep', 'Giữ')}
                  error={r.issue() || undefined}
                  readClipboard={props.readClipboard}
                  onChange={next => {
                    r.setEditing(cur => (cur ? {...cur, text: next} : cur));
                    r.setIssue('');
                  }}
                  onConfirm={r.finishEdit}
                  onCancel={r.cancelEdit}
                />
              );
            }}
          </Show>
        </Match>

        <Match when={r.stage() === 'confirm'}>
          <OpenDialogSelect
            width={props.width}
            embedded={props.embedded}
            filterable={false}
            title={r.importing ? r.tr('Confirm import', 'Xác nhận nhập') : r.tr('Confirm setup', 'Xác nhận thiết lập')}
            closeLabel={r.tr('esc back', 'esc quay lại')}
            options={r.confirmOptions()}
            notice={r.confirmNotice()}
            detailLines={() => r.confirmLines()}
            isActive={!r.task.busy()}
            onClose={r.confirmBack}
          />
        </Match>

        <Match when={r.stage() === 'results'}>
          <OpenDialogSelect
            width={props.width}
            embedded={props.embedded}
            filterable={false}
            title={r.importing ? r.tr('Import results', 'Kết quả nhập') : r.tr('Setup results', 'Kết quả thiết lập')}
            selectLabel={r.tr('done', 'xong')}
            closeLabel={r.tr('esc done', 'esc xong')}
            options={r.resultOptions()}
            onClose={props.onBack}
          />
        </Match>
      </Switch>
    </Show>
  );
}
