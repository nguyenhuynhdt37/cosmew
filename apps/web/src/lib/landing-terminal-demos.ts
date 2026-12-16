import type {Locale} from './site-config';

export type HeroDemoId = 'patch' | 'image' | 'sandbox';

export interface HeroDemoLine {
  readonly kind: 'meta' | 'add' | 'remove' | 'info' | 'success' | 'warn';
  readonly text: string;
}

export interface HeroTerminalScenario {
  readonly id: HeroDemoId;
  readonly tabLabel: Record<Locale, string>;
  readonly repoPath: string;
  readonly prompt: Record<Locale, string>;
  readonly commandTag: string;
  readonly toolTitle: string;
  readonly toolMeta: Record<Locale, string>;
  readonly lines: readonly HeroDemoLine[];
  readonly approvalPrompt?: Record<Locale, {readonly title: string; readonly options: readonly string[]}>;
  readonly statusMode: string;
  readonly statusModel: string;
  readonly statusVault: string;
}

export const HERO_TERMINAL_SCENARIOS: readonly HeroTerminalScenario[] = [
  {
    id: 'patch',
    tabLabel: {en: 'Code & Patch', vi: 'Mã nguồn & Patch'},
    repoPath: 'cosmew · ~/workspace/acme-api',
    prompt: {
      en: 'Harden webhook signature verification with constant-time compare.',
      vi: 'Tăng cường xác thực chữ ký webhook bằng so sánh hằng thời gian.',
    },
    commandTag: 'plan → read → apply_patch',
    toolTitle: 'apply_patch · src/http/webhook-auth.ts',
    toolMeta: {en: 'Diff preview · +3 / -1', vi: 'Xem trước diff · +3 / -1'},
    lines: [
      {kind: 'meta', text: '@@ -24,4 +24,6 @@ export function verifyWebhook(sig, digest)'},
      {kind: 'remove', text: '-  return sig === digest;'},
      {kind: 'add', text: '+  const a = Buffer.from(sig, "utf8");'},
      {kind: 'add', text: '+  const b = Buffer.from(digest, "utf8");'},
      {kind: 'add', text: '+  return a.length === b.length && timingSafeEqual(a, b);'},
    ],
    approvalPrompt: {
      en: {
        title: 'ToolDispatcher · Edit inside trusted workspace',
        options: ['[1] Allow once', '[2] Allow session', '[3] Switch acceptEdits'],
      },
      vi: {
        title: 'ToolDispatcher · Sửa tệp trong workspace tin cậy',
        options: ['[1] Duyệt lần này', '[2] Duyệt cả phiên', '[3] Bật acceptEdits'],
      },
    },
    statusMode: 'mode: default',
    statusModel: 'claude-sonnet-4-6',
    statusVault: 'vault: 0600 file-key',
  },
  {
    id: 'image',
    tabLabel: {en: 'Generate Image', vi: 'Tạo ảnh đa tài khoản'},
    repoPath: 'cosmew · ~/workspace/acme-web',
    prompt: {
      en: 'Create a dark architectural hero glow matching our #0a0b0e obsidian palette.',
      vi: 'Tạo hình nền kiến trúc ánh sáng hổ phách khớp bảng màu obsidian #0a0b0e.',
    },
    commandTag: '/image-model → generate_image',
    toolTitle: 'generate_image · public/hero.png',
    toolMeta: {en: '4-Tier Route · ADR 0200', vi: 'Định tuyến 4 tầng · ADR 0200'},
    lines: [
      {kind: 'info', text: 'route   agy-ultra · ag/gemini-3.1-flash-image [Tier 3 · Gemini Nano Banana]'},
      {kind: 'meta', text: 'guard   fail-explicit=true · inline base64 only · SSRF URL fetch disabled'},
      {kind: 'success', text: 'verify  magic-bytes=89 50 4E 47 (image/png) · 1.24 MiB · 16:9 high'},
      {kind: 'success', text: 'saved   public/hero.png via descriptor-relative openat (O_NOFOLLOW)'},
    ],
    statusMode: 'mode: acceptEdits',
    statusModel: 'ag/gemini-3.1-flash-image',
    statusVault: 'vault: 0600 file-key',
  },
  {
    id: 'sandbox',
    tabLabel: {en: 'MCP & Sandbox', vi: 'MCP & Sandbox'},
    repoPath: 'cosmew · ~/workspace/checkout-svc',
    prompt: {
      en: 'Pull unresolved Sentry errors and run the integration test suite safely.',
      vi: 'Lấy lỗi Sentry chưa xử lý và chạy bộ kiểm thử tích hợp trong sandbox.',
    },
    commandTag: 'tool_search → mcp__sentry → seatbelt',
    toolTitle: 'mcp__sentry__list_issues · sandbox proxy',
    toolMeta: {en: 'Seatbelt / bwrap active', vi: 'Seatbelt / bwrap đang bật'},
    lines: [
      {kind: 'info', text: 'search  tool_search("sentry issues") → loaded 2 deferred MCP tools'},
      {kind: 'success', text: 'proxy   CONNECT sentry.io:443 [ALLOWED by sandbox.network.allowedDomains]'},
      {kind: 'warn', text: 'shield  blocked write/read probes to .git/**, .cosmew/**, ~/.ssh/**'},
      {kind: 'success', text: 'result  3 matching issues attached · 0 secrets leaked (redacted audit)'},
    ],
    statusMode: 'mode: acceptEdits · sandbox',
    statusModel: 'gpt-5.3-codex',
    statusVault: 'vault: 0600 file-key',
  },
];
