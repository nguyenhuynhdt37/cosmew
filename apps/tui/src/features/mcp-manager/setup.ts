import {englishMcpText, type McpTranslate} from './copy';
import type {
  McpImportCandidate,
  McpImportSource,
  McpManagedValue,
  McpManagementAction,
  McpServerConfiguration,
} from '@cosmew/sdk';

export const visibleImportSources = (sources: McpImportSource[]) =>
  sources.filter(source => source.candidates.length || source.problems.length);

export function importLabel(sources: McpImportSource[], tr: McpTranslate = englishMcpText): string | undefined {
  const available = sources
    .map(source => ({label: source.label, count: source.candidates.filter(item => !item.alreadyConfigured).length}))
    .filter(source => source.count);
  const count = available.reduce((sum, source) => sum + source.count, 0);
  if (count)
    return tr(
      `Import ${count} ${count === 1 ? 'server' : 'servers'} from ${available.map(source => source.label).join(', ')}`,
      `Nhập ${count} máy chủ từ ${available.map(source => source.label).join(', ')}`,
    );
}

export function targetDescription(
  config: McpServerConfiguration,
  short = false,
  tr: McpTranslate = englishMcpText,
): string {
  if (config.transport === 'http') {
    const [endpoint, query] = config.url.split('?', 2);
    const target = endpoint + (query !== undefined ? '?…' : '');
    return short ? target : tr(`Connects to: ${target}`, `Kết nối đến: ${target}`);
  }
  const args = config.args ?? [];
  const command = [config.command, ...args.map((arg, at) => displayArgument(arg, args[at - 1]))]
    .map(part => (/\s/.test(part) || !part ? JSON.stringify(part) : part))
    .join(' ');
  return short ? command : tr(`Runs on your computer: ${command}`, `Chạy trên máy này: ${command}`);
}

function displayArgument(arg: string, previous: string | undefined): string {
  const assignment = /^(-*[\w-]+)=(.*)$/.exec(arg);
  if (assignment && isSecretValue(assignment[1]!, assignment[2]!)) return `${assignment[1]}=•••`;
  if ((previous?.startsWith('-') && isSecretKey(previous)) || isSecretValue('', arg)) return '•••';
  return arg;
}

export function targetSummary(config: McpServerConfiguration, tr: McpTranslate = englishMcpText): string {
  const target = targetDescription(config, true, tr);
  return target.length <= 116 ? target : target.slice(0, 113) + '…';
}

export function setupNameError(
  name: string,
  existing: readonly string[],
  tr: McpTranslate = englishMcpText,
): string | undefined {
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(name) || name.includes('__') || ['prototype', 'constructor'].includes(name))
    return tr(
      'Use 1–32 letters, digits, hyphens or single underscores. Choose a different name if this one is reserved.',
      'Dùng 1–32 chữ cái, chữ số, dấu gạch ngang hoặc gạch dưới đơn. Chọn tên khác nếu tên này đã được dành riêng.',
    );
  if (existing.includes(name))
    return tr('This name is already used. Choose a different name.', 'Tên này đã được dùng. Hãy chọn tên khác.');
}

export interface CandidateDraft {
  candidate: McpImportCandidate;
  name: string;
  edits: Record<string, string>;
}

export function candidateFields(draft: CandidateDraft) {
  const {config, needsValue, secretKeys} = draft.candidate;
  const values = config.transport === 'http' ? config.headers : config.env;
  return [...new Set([...Object.keys(values ?? {}), ...needsValue])].map(key => {
    const edited = Object.hasOwn(draft.edits, key);
    const original = Object.hasOwn(values ?? {}, key) ? values![key]! : '';
    const preview = original.startsWith('cosmew-import:');
    const value = edited ? draft.edits[key]! : original;
    const shellRef = edited ? shellReference(value) : (shellReference(value) ?? hostVariableNames(value).join(', $'));
    return {
      key,
      edited,
      value,
      preview: preview && !edited,
      renamedPreview: false,
      secret: secretKeys.includes(key) || preview || isSecretValue(key, value),
      required: needsValue.includes(key),
      shellRef,
    };
  });
}

export function shellReference(value: string): string | undefined {
  return /^(?:(?:Bearer|Basic|Digest|Token|ApiKey) )?\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/i.exec(value)?.[1];
}

export function isSecretKey(key: string): boolean {
  return /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|COOKIE|SESSION|AUTHORIZATION|(?:^|[_-])(?:PAT|AUTH)(?:[_-]|$)/i.test(
    key,
  );
}

/** Giá trị mới nhập chưa có bản xem trước từ backend. Khớp theo các dạng thông tin xác thực hỗ trợ để che giấu. */
export function isSecretValue(key: string, value: string): boolean {
  const normalized = value.trim();
  return (
    isSecretKey(key) ||
    /^(?:Bearer|Basic|Digest|Token|ApiKey)\s+.+$/i.test(normalized) ||
    /^(?:gh[pousr]_|github_pat_|sk-|rk-|xox[\w-]*-|npm_|glpat-|pypi-|eyJ[\w-]+\.)|^[a-z0-9+/_-]{32,}={0,2}$/i.test(
      normalized,
    ) ||
    /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i.test(normalized)
  );
}

function hostVariableNames(value: string): string[] {
  return [...new Set([...value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^{}]*))?\}/g)].map(match => match[1]!))];
}

export function fieldLabel(value: McpManagedValue, tr: McpTranslate = englishMcpText): string {
  switch (value.kind) {
    case 'missing':
      return 'missing';
    case 'keyring':
      return 'keychain';
    case 'host-env': {
      const names = hostVariableNames(value.value ?? '').map(name => '$' + name);
      return names.length
        ? tr(`from your shell: ${names.join(', ')}`, `từ shell: ${names.join(', ')}`)
        : tr('from your shell', 'từ shell');
    }
    case 'plain':
      return value.value === undefined
        ? tr('••• · stored as text', '••• · lưu dưới dạng văn bản')
        : value.value || '«empty»';
  }
}

export function maskPasteSnippetLine(line: string): {text: string; masked: boolean} {
  let masked = false;
  let result = line;

  // 1. Cặp key-value chuỗi JSON mà khóa hoặc giá trị trông giống bí mật.
  result = result.replace(
    /("((?:[^"\\]|\\.)*)"\s*:\s*)"((?:[^"\\]|\\.)*)"/g,
    (full, prefix: string, key: string, val: string) => {
      if (!val || shellReference(val)) return full;
      if (isSecretKey(key) || isSecretValue(key, val)) {
        masked = true;
        return `${prefix}"•••"`;
      }
      return full;
    },
  );

  // 2. URL có nhúng mật khẩu userinfo hoặc tham số truy vấn nhạy cảm.
  result = result.replace(
    /([a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^/\s@]+)(@)/gi,
    (_full, left: string, _pass: string, at: string) => {
      masked = true;
      return `${left}•••${at}`;
    },
  );
  result = result.replace(/([?&])([A-Za-z0-9_.-]+)=([^&\s"']+)/g, (full, sep: string, key: string, val: string) => {
    if (!val || shellReference(val)) return full;
    if (isSecretKey(key) || isSecretValue(key, val)) {
      masked = true;
      return `${sep}${key}=•••`;
    }
    return full;
  });

  // 3. Cặp Key=value hoặc HTTP Header "Key: value" (tránh nhận nhầm scheme giao thức như https://).
  result = result.replace(
    /\b([A-Za-z_][A-Za-z0-9_.-]{0,63}|--?[A-Za-z0-9][A-Za-z0-9_-]{0,63})\s*(=|:(?!\/\/))\s*("([^"\\]|\\.)*"|'[^']*'|[^\s,;]+)/g,
    (full, key: string, op: string, rawVal: string) => {
      const cleanVal = rawVal.replace(/^["']|["']$/g, '');
      if (!cleanVal || cleanVal === '•••' || shellReference(cleanVal)) return full;
      if (isSecretKey(key) || isSecretValue(key, cleanVal)) {
        masked = true;
        const quote =
          rawVal.startsWith('"') && rawVal.endsWith('"')
            ? '"'
            : rawVal.startsWith("'") && rawVal.endsWith("'")
              ? "'"
              : '';
        return `${key}${op === '=' ? '=' : ': '}${quote}•••${quote}`;
      }
      return full;
    },
  );

  // 4. Scheme xác thực tường minh (Bearer/Basic/Token/ApiKey <secret>) hoặc tiền tố token đã biết.
  result = result.replace(
    /\b(Bearer|Basic|Digest|Token|ApiKey)\s+([^\s"']+)/gi,
    (full, scheme: string, token: string) => {
      if (token === '•••' || shellReference(token)) return full;
      masked = true;
      return `${scheme} •••`;
    },
  );

  // 5. Cờ CLI bí mật cách nhau bằng khoảng trắng (`--token <val>`, `--api-key <val>`) hoặc token bí mật đứng riêng.
  const parts = result.split(/(\s+)/);
  for (let i = 0; i < parts.length; i += 2) {
    const token = parts[i] ?? '';
    if (!token || token === '•••') continue;
    const prev = i >= 2 ? (parts[i - 2] ?? '') : '';
    const unquoted = token.replace(/^["']|["']$/g, '');
    if (prev.startsWith('-') && isSecretKey(prev) && unquoted && !shellReference(unquoted)) {
      masked = true;
      parts[i] =
        token.startsWith('"') && token.endsWith('"')
          ? '"•••"'
          : token.startsWith("'") && token.endsWith("'")
            ? "'•••'"
            : '•••';
      continue;
    }
    if (
      !/^https?:\/\//i.test(unquoted) &&
      !unquoted.startsWith('@') &&
      !unquoted.includes('/') &&
      isSecretValue('', unquoted)
    ) {
      masked = true;
      parts[i] = '•••';
    }
  }
  result = parts.join('');

  return {text: result, masked};
}

export function addCandidate(
  draft: CandidateDraft,
  options?: {connectImmediately?: boolean},
): Extract<McpManagementAction, {type: 'add'}> {
  const {config} = draft.candidate;
  const fields = candidateFields(draft);
  const connectImmediately = options?.connectImmediately ?? true;
  const secrets = Object.fromEntries(
    fields
      .filter(field => field.edited && field.secret && !field.shellRef && field.value.trim())
      .map(field => [field.key, field.value]),
  );
  const values = Object.fromEntries(
    fields.map(field => [field.key, Object.hasOwn(secrets, field.key) ? '' : field.value]),
  );
  const keptPreview = draft.name !== draft.candidate.name && fields.some(field => field.preview);
  return {
    type: 'add',
    name: draft.name,
    ...(keptPreview ? {previewOriginName: draft.candidate.name} : {}),
    config:
      config.transport === 'http'
        ? {...config, headers: values, enabled: connectImmediately}
        : {...config, env: values, enabled: connectImmediately},
    ...(Object.keys(secrets).length ? {secrets} : {}),
  };
}
