import type {McpManagedServer, McpManagementAction} from '@cosmew/sdk';
import type {McpTranslate} from '../copy';
import {fieldLabel, isSecretKey, isSecretValue, shellReference} from '../setup';
import type {OpenDialogSelectOption} from '../../../ui/dialog/open-dialog-select/types';

export type EnvValueItem = NonNullable<McpManagedServer['env']>[number];

const SENSITIVE_ENV_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|BEARER|PRIVATE|AUTH/i;

/** Only mask env/header values whose names indicate credentials or whose backend source is opaque/keyring. */
export function isSensitiveEnvName(name: string): boolean {
  return SENSITIVE_ENV_NAME.test(name) || isSecretKey(name);
}

export function shouldMaskEnvValue(key: string, item: EnvValueItem | undefined): boolean {
  return isSensitiveEnvName(key) || item?.kind === 'keyring' || (item?.kind === 'plain' && item.value === undefined);
}

export function buildEnvUpdateAction(opts: {
  serverName: string;
  headers: boolean;
  key: string;
  item: EnvValueItem | undefined;
  next: string | null;
}): McpManagementAction {
  const secret =
    opts.next &&
    !shellReference(opts.next) &&
    (isSensitiveEnvName(opts.key) ||
      isSecretValue(opts.key, opts.next) ||
      opts.item?.kind === 'keyring' ||
      (opts.item?.kind === 'plain' && opts.item.value === undefined));
  const patch = {[opts.key]: secret ? '' : opts.next};
  const secrets = secret ? {[opts.key]: opts.next!} : undefined;
  return opts.headers
    ? {type: 'set-headers', name: opts.serverName, headers: patch, ...(secrets ? {secrets} : {})}
    : {type: 'set-env', name: opts.serverName, env: patch, ...(secrets ? {secrets} : {})};
}

export function validateEnvKey(
  raw: string,
  headers: boolean,
  existing: readonly EnvValueItem[],
  tr: McpTranslate,
): {ok: true; name: string} | {ok: false; error: string} {
  const name = raw.trim();
  const valid = headers ? /^[\w-]{1,64}$/.test(name) : /^[A-Za-z_][A-Za-z0-9_]{0,64}$/.test(name);
  if (!valid || name === '__proto__') {
    return {
      ok: false,
      error: headers
        ? tr(
            'Use up to 64 letters, digits, hyphens or underscores.',
            'Dùng tối đa 64 chữ cái, chữ số, dấu gạch ngang hoặc gạch dưới.',
          )
        : tr(
            'Use up to 65 letters, digits or underscores. Start with a letter or underscore.',
            'Dùng tối đa 65 chữ cái, chữ số hoặc dấu gạch dưới. Bắt đầu bằng chữ cái hoặc dấu gạch dưới.',
          ),
    };
  }
  if (existing.some(item => (headers ? item.key.toLowerCase() === name.toLowerCase() : item.key === name))) {
    return {
      ok: false,
      error: tr(
        'This name already exists. Edit it from the list.',
        'Tên này đã tồn tại. Hãy sửa mục đó trong danh sách.',
      ),
    };
  }
  return {ok: true, name};
}

export function envValueDescription(key: string, item: EnvValueItem | undefined, tr: McpTranslate): string {
  const mask = shouldMaskEnvValue(key, item);
  if (!mask) {
    return tr(
      'Visible configuration value. Use ${VAR} to read from your shell.',
      'Giá trị được lưu dưới dạng văn bản. Dùng ${VAR} để đọc từ shell.',
    );
  }
  if (isSensitiveEnvName(key) || item?.kind === 'keyring' || (item?.kind === 'plain' && item.value === undefined)) {
    return tr(
      'Saved in your system keychain. Use ${VAR} to read from your shell instead.',
      'Giá trị được lưu trong kho khóa hệ thống. Dùng ${VAR} để đọc từ shell.',
    );
  }
  return tr('The value is hidden while you type.', 'Giá trị được che khi nhập.');
}

export function buildEnvListOptions(opts: {
  values: readonly EnvValueItem[];
  headers: boolean;
  canSecure: boolean;
  tr: McpTranslate;
  onSelectEntry: (key: string) => void;
  onStartAdd: () => void;
  onAskSecure: () => void;
}): readonly OpenDialogSelectOption<string>[] {
  const {tr} = opts;
  return [
    ...opts.values.map(item => {
      const label = fieldLabel(item, tr);
      return {
        id: `entry:${item.key}`,
        value: item.key,
        title: item.key,
        description: label,
        category: opts.headers ? tr('Headers', 'Tiêu đề HTTP') : tr('Variables', 'Biến môi trường'),
        footer:
          item.kind === 'missing'
            ? tr('Required !', 'Bắt buộc !')
            : item.kind === 'keyring'
              ? tr('Keychain', 'Kho khóa')
              : item.kind === 'host-env'
                ? tr('Shell', 'Shell')
                : tr('Plain', 'Văn bản thường'),
        footerTone:
          item.kind === 'missing'
            ? ('warning' as const)
            : item.kind === 'keyring'
              ? ('success' as const)
              : ('dim' as const),
        detail: [`${item.key} · ${label}`],
        onSelect: () => opts.onSelectEntry(item.key),
      };
    }),
    {
      id: 'add',
      value: '__add__',
      title: opts.headers ? tr('Add header…', 'Thêm tiêu đề…') : tr('Add variable…', 'Thêm biến…'),
      description: opts.headers
        ? tr('Add a new HTTP header or API key', 'Thêm tiêu đề HTTP hoặc khóa API')
        : tr('Add a new environment variable or secret', 'Thêm biến môi trường hoặc giá trị bí mật'),
      category: tr('Actions', 'Thao tác'),
      footer: 'Ctrl+A',
      footerTone: 'accent',
      onSelect: opts.onStartAdd,
    },
    ...(opts.canSecure
      ? [
          {
            id: 'secure',
            value: '__secure__',
            title: tr('Move secrets to keychain', 'Chuyển bí mật vào kho khóa'),
            description: tr(
              'Migrate plaintext secrets into the OS keychain',
              'Chuyển giá trị bí mật dạng văn bản vào kho khóa hệ thống',
            ),
            category: tr('Actions', 'Thao tác'),
            footer: tr('Keychain', 'Kho khóa'),
            footerTone: 'warning' as const,
            onSelect: opts.onAskSecure,
          },
        ]
      : []),
  ];
}

export function buildEnvEntryActions(opts: {
  shouldMask: boolean;
  tr: McpTranslate;
  onEdit: () => void;
  onRemove: () => void;
}): readonly OpenDialogSelectOption<string>[] {
  const {tr} = opts;
  return [
    {
      value: 'edit',
      title: tr('Edit value…', 'Sửa giá trị…'),
      description: opts.shouldMask
        ? tr('Enter a new masked secret or ${ENV_VAR}', 'Nhập giá trị bí mật mới hoặc ${ENV_VAR}')
        : tr('Enter a new value or ${ENV_VAR}', 'Nhập giá trị mới hoặc ${ENV_VAR}'),
      footer: tr('Edit', 'Sửa'),
      footerTone: 'accent',
      onSelect: opts.onEdit,
    },
    {
      value: 'remove',
      title: tr('Remove…', 'Xóa…'),
      description: tr('Delete this entry from server configuration', 'Xóa mục này khỏi cấu hình máy chủ'),
      footer: tr('Danger', 'Nguy hiểm'),
      footerTone: 'error',
      onSelect: opts.onRemove,
    },
  ];
}

export function buildEnvListDetailLines(
  hasValues: boolean,
  headers: boolean,
  activeDetail: string | readonly string[] | undefined,
  tr: McpTranslate,
): readonly string[] {
  if (!hasValues) {
    return [
      headers
        ? tr('No API keys or headers configured yet.', 'Chưa cấu hình khóa API hoặc tiêu đề HTTP nào.')
        : tr('No API keys or settings configured yet.', 'Chưa cấu hình khóa API hoặc biến môi trường nào.'),
    ];
  }
  if (!activeDetail) return [];
  return typeof activeDetail === 'string' ? [activeDetail] : activeDetail;
}
