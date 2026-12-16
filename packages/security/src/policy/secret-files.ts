/**
 * Policy đọc mặc định cho TOOLS1 (ADR 0017). Thứ tự xét là deny → ask → allow: nhóm đầu tiên
 * khớp sẽ quyết định, nên không allow nào ghi đè được deny. Lát này không có rule người dùng tự sửa;
 * đường dẫn ngoài workspace không bao giờ đi tới đây (tầng workspace chặn trước).
 */

/**
 * Các tên tệp thường chứa bí mật. Một bảng dùng chung cho cả tool đọc (ask) và sandbox lệnh
 * (luôn che giấu, ADR 0022) để hai nơi không bị lệch nhau. So khớp không phân biệt hoa/thường.
 */
export const SECRET_FILE_RULES: readonly {match: 'exact' | 'prefix' | 'suffix'; value: string}[] = [
  {match: 'exact', value: '.env'},
  {match: 'prefix', value: '.env.'},
  {match: 'suffix', value: '.pem'},
  {match: 'suffix', value: '.key'},
  {match: 'suffix', value: '.p12'},
  {match: 'suffix', value: '.pfx'},
  {match: 'prefix', value: 'id_rsa'},
  {match: 'prefix', value: 'id_ed25519'},
  {match: 'prefix', value: 'id_ecdsa'},
  {match: 'exact', value: '.npmrc'},
  {match: 'exact', value: '.netrc'},
  {match: 'exact', value: '.pgpass'},
];

/** Các tệp mẫu được thiết kế để chia sẻ. */
export const SECRET_FILE_EXCEPTIONS: readonly string[] = ['.env.example', '.env.sample', '.env.template'];

/**
 * Các thư mục dưới home của người dùng mà lệnh không bao giờ được đọc hoặc ghi (ADR 0061): thông tin
 * xác thực, khoá, keychain, hồ sơ trình duyệt và trạng thái agent khác. Mọi nơi khác được đọc;
 * đây là danh sách nhạy cảm mặc định, các rule từ chối `Read(...)` sẽ bổ sung thêm vào.
 */
export const SENSITIVE_HOME_PATHS: readonly string[] = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.azure',
  '.kube',
  '.config/gcloud',
  '.config/gh',
  '.config/op',
  '.docker/config.json',
  '.git-credentials',
  '.codex',
  '.claude',
  '.cosmew',
  '.futryn',
  '.hannes',
  'Library/Keychains',
  'Library/Cookies',
  'Library/Safari',
  'Library/Mail',
  'Library/Messages',
  'Library/Application Support/Google/Chrome',
  'Library/Application Support/Chromium',
  'Library/Application Support/Microsoft Edge',
  'Library/Application Support/BraveSoftware',
  'Library/Application Support/Arc',
  'Library/Application Support/Vivaldi',
  'Library/Application Support/Firefox',
  'Library/Application Support/com.apple.sharedfilelist',
  '.mozilla',
  '.config/google-chrome',
  '.config/chromium',
  '.config/BraveSoftware',
  '.local/share/keyrings',
];

export const PROTECTED_STATE_READ_REASON = 'hannes-state';

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SECRET_NAMES = SECRET_FILE_RULES.map(
  rule =>
    new RegExp(
      rule.match === 'exact'
        ? `^${escape(rule.value)}$`
        : rule.match === 'prefix'
          ? `^${escape(rule.value)}${rule.value.endsWith('.') ? '.+' : ''}`
          : `${escape(rule.value)}$`,
      'i',
    ),
);
const SECRET_EXCEPTIONS = SECRET_FILE_EXCEPTIONS.map(name => new RegExp(`^${escape(name)}$`, 'i'));

/** Đối chiếu policy tệp bí mật với đường dẫn đã chuẩn hoá hoặc đường dẫn gốc hệ điều hành. */
export function isSecretFile(path: string): boolean {
  const name = path.split(/[\\/]/).at(-1) ?? '';
  return SECRET_NAMES.some(pattern => pattern.test(name)) && !SECRET_EXCEPTIONS.some(pattern => pattern.test(name));
}
