export type Locale = 'en' | 'vi';

export const DEFAULT_SITE_URL = 'https://cosmew.itup.io.vn';
export const GITHUB_REPO_URL = 'https://github.com/nguyenhuynhdt37/cosmew';
export const PUBLIC_RELEASE_VERSION = '0.5.0';
export const PUBLIC_CONTRACT_VERSION = '1.113';
export const PUBLIC_CONTRACT_MINOR = 113;
/** Standard model-facing built-in tools in ToolDispatcher (25 core; 29 total incl. write_stdin/restore_checkpoint/tool_search/mcp_resource). */
export const PUBLIC_BUILTIN_TOOLS_COUNT = 25;
export const PUBLIC_SQLITE_SCHEMA_VERSION = 17;
export const PUBLIC_HOOK_EVENTS_COUNT = 20;
export const PUBLIC_AUTO_COMPACT_PCT = 80;
export const TARGET_RUNTIME_LABEL = 'Bun 1.4.4 / TypeScript';

export interface InstallMethod {
  readonly id: 'npm' | 'bun' | 'pnpm' | 'source';
  readonly label: string;
  readonly command: string;
  readonly note: Record<Locale, string>;
}

export const INSTALL_METHODS: readonly InstallMethod[] = [
  {
    id: 'npm',
    label: 'npm',
    command: 'npm install -g cosmew',
    note: {
      en: 'Installs the lightweight CLI wrapper plus your platform binary with zero postinstall scripts.',
      vi: 'Cài wrapper CLI siêu nhẹ cùng binary bản địa theo đúng hệ điều hành, không chạy postinstall script.',
    },
  },
  {
    id: 'bun',
    label: 'bun',
    command: 'bun add -g cosmew',
    note: {
      en: 'Global install with Bun 1.4.4+ for instant startup and native SQLite session storage.',
      vi: 'Cài đặt toàn cục bằng Bun 1.4.4+ với thời gian khởi động tức thì và lưu trữ SQLite cục bộ.',
    },
  },
  {
    id: 'pnpm',
    label: 'pnpm',
    command: 'pnpm add -g cosmew',
    note: {
      en: 'Supports global pnpm stores across macOS (arm64/x64), Linux (x64/arm64), and Windows x64.',
      vi: 'Hỗ trợ global store của pnpm trên macOS (arm64/x64), Linux (x64/arm64) và Windows x64.',
    },
  },
  {
    id: 'source',
    label: 'source',
    command:
      'git clone https://github.com/nguyenhuynhdt37/cosmew.git && cd cosmew && bun install --frozen-lockfile --ignore-scripts && bun run link:cli',
    note: {
      en: 'Runs directly from the TypeScript source tree via Bun 1.4.4 without a separate build step.',
      vi: 'Chạy trực tiếp từ mã nguồn TypeScript bằng Bun 1.4.4, không cần bước biên dịch trung gian.',
    },
  },
];

export function normalizeSiteUrl(raw?: string): string {
  const candidate = (raw ?? '').trim() || DEFAULT_SITE_URL;
  const trimmed = candidate.replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid PUBLIC_SITE_URL: "${candidate}". Expected an http(s) URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported protocol in PUBLIC_SITE_URL: "${parsed.protocol}".`);
  }
  return trimmed;
}

export function normalizeBasePath(raw?: string): string {
  const cleaned = (raw ?? '').trim().replace(/^\/+|\/+$/g, '');
  return cleaned ? `/${cleaned}` : '';
}

export function withBase(path: string, basePath = ''): string {
  if (/^(?:https?:|mailto:|#)/i.test(path)) return path;
  const normalizedBase = normalizeBasePath(basePath);
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (!normalizedBase) return normalizedPath;
  if (normalizedPath === '/') return `${normalizedBase}/`;
  return `${normalizedBase}${normalizedPath}`;
}

export function stripBase(pathname: string, basePath = ''): string {
  const normalizedBase = normalizeBasePath(basePath);
  let stripped = pathname.trim() || '/';
  if (normalizedBase && stripped.startsWith(normalizedBase)) {
    const rest = stripped.slice(normalizedBase.length);
    if (!rest || rest.startsWith('/')) stripped = rest || '/';
  }
  return stripped.startsWith('/') ? stripped : `/${stripped}`;
}

export function getLocaleHref(targetLocale: Locale, currentPath: string, basePath = ''): string {
  const clean = stripBase(currentPath, basePath);
  const withoutLocale = clean === '/vi' || clean === '/vi/' ? '/' : clean.replace(/^\/vi(?=\/)/, '');
  const targetPath =
    targetLocale === 'vi' ? (withoutLocale === '/' ? '/vi/' : `/vi${withoutLocale}`) : withoutLocale || '/';
  return withBase(targetPath, basePath);
}

export function getEnvSiteConfig(): {site: string; base: string} {
  const env = typeof process !== 'undefined' && process.env ? process.env : {};
  const site = normalizeSiteUrl(env.PUBLIC_SITE_URL);
  const base = normalizeBasePath(env.PUBLIC_BASE_PATH);
  return {site, base};
}
