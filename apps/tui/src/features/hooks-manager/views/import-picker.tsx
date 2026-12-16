/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import type {HookEventName, HookHandlerDefinition, HookSettingsScope} from '@cosmew/contracts';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {safeText} from '../../../ui/primitives/text-line';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import type {ImportCandidateRow} from '../types';
import {buildImportDetailLines, isRowUntrusted} from './import-helpers';

type ImportScopeChoice = 'user' | 'local' | 'customize' | 'dry-run';

export interface ImportCandidatePickerProps {
  row: ImportCandidateRow;
  width: number;
  embedded?: boolean;
  busy: boolean;
  isActive: boolean;
  notice?: OpenDialogStatusNotice;
  onImport: (
    scope: HookSettingsScope,
    items: Array<{event: HookEventName; matcher?: string; definition: HookHandlerDefinition}>,
  ) => void;
  onCustomize: (row: ImportCandidateRow) => void;
  onDryRun: (draft: {event: HookEventName; matcher?: string; definition: HookHandlerDefinition}) => void;
  onBack: () => void;
}

/** Trình chọn phạm vi để nhập an toàn một hook ngoài phát hiện được trong 1 bước. */
export function ImportCandidatePicker(props: ImportCandidatePickerProps) {
  const t = useTranslateText();
  const untrusted = () => isRowUntrusted(props.row);

  const options = createMemo<OpenDialogSelectOption<ImportScopeChoice>[]>(() => {
    const userOption: OpenDialogSelectOption<ImportScopeChoice> = {
      id: 'import-user',
      value: 'user',
      title: t('Import to User (~/.cosmew/settings.json)', 'Nhập vào cài đặt người dùng (~/.cosmew/settings.json)'),
      category: t('Destination Scope', 'Phạm vi lưu'),
      description: untrusted()
        ? t(
            '⚠ Untrusted workspace command — verify carefully before activating in User scope',
            '⚠ Lệnh từ kho mã chưa được tin cậy. Hãy kiểm tra kỹ trước khi bật trong phạm vi người dùng.',
          )
        : t('Personal settings — active immediately', 'Cài đặt cá nhân · Có hiệu lực ngay'),
      footer: untrusted() ? t('Verify ⚠', 'Cần kiểm tra ⚠') : t('Active now', 'Có hiệu lực ngay'),
      footerTone: untrusted() ? 'warning' : 'success',
      disabled: props.busy,
    };
    const localOption: OpenDialogSelectOption<ImportScopeChoice> = {
      id: 'import-local',
      value: 'local',
      title: t(
        'Import to Local (.cosmew/settings.local.json)',
        'Nhập vào cài đặt cục bộ (.cosmew/settings.local.json)',
      ),
      category: t('Destination Scope', 'Phạm vi lưu'),
      description: t(
        'Repository local — stays untrusted until approved in /permissions',
        'Cài đặt cục bộ của kho mã · Chỉ được tin cậy sau khi duyệt trong /permissions',
      ),
      footer: t('SHA-256 trust', 'Cần duyệt mã băm SHA-256'),
      footerTone: 'warning',
      disabled: props.busy,
    };
    // Với hook workspace chưa tin cậy, đặt phạm vi Local có cổng SHA-256 an toàn hơn lên đầu.
    const scopeOptions = untrusted() ? [localOption, userOption] : [userOption, localOption];
    return [
      ...scopeOptions,
      {
        id: 'dry-run',
        value: 'dry-run',
        title: t('Dry-run Test before importing', 'Chạy thử mô phỏng trước khi nhập'),
        category: t('Options', 'Tùy chọn'),
        description: t(
          'Validate matcher & schema safely without executing',
          'Kiểm tra quy tắc khớp và cấu trúc mà không thực thi lệnh',
        ),
        footer: t('Safe', 'An toàn'),
        footerTone: 'path',
        disabled: props.busy,
      },
      {
        id: 'customize',
        value: 'customize',
        title: t('Customize before saving', 'Tùy chỉnh trước khi lưu'),
        category: t('Options', 'Tùy chọn'),
        description: t(
          'Open Quick Hook Builder prefilled with this hook',
          'Mở trình tạo nhanh với cấu hình của hook này',
        ),
        footer: t('Builder →', 'Trình tạo →'),
        footerTone: 'accent',
        disabled: props.busy,
      },
    ];
  });

  const handleSelect = (opt: OpenDialogSelectOption<ImportScopeChoice>) => {
    if (props.busy) return;
    const c = props.row.candidate;
    if (opt.value === 'user' || opt.value === 'local') {
      props.onImport(opt.value, [
        {
          event: c.event,
          ...(c.matcher ? {matcher: c.matcher} : {}),
          definition: c.definition,
        },
      ]);
    } else if (opt.value === 'customize') {
      props.onCustomize(props.row);
    } else {
      props.onDryRun({event: c.event, matcher: c.matcher, definition: c.definition});
    }
  };

  const title = () => {
    const c = props.row.candidate;
    return t(
      `Import · ${c.event}${c.matcher ? ` · ${safeText(c.matcher)}` : ''}`,
      `Nhập · ${c.event}${c.matcher ? ` · ${safeText(c.matcher)}` : ''}`,
    );
  };

  return (
    <OpenDialogSelect<ImportScopeChoice>
      title={title()}
      subtitle={safeText(props.row.source.label)}
      filterable={false}
      options={options()}
      notice={props.notice}
      detailLines={() => buildImportDetailLines(props.row, [props.row.source], untrusted(), t)}
      selectLabel={t('import', 'nhập')}
      closeLabel={t('esc back', 'esc quay lại')}
      onSelect={handleSelect}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive}
      onClose={props.onBack}
    />
  );
}
