import {WEB_COMPANION_BODY_MARKUP} from './markup';
import {WEB_COMPANION_SCRIPT_ACTIONS} from './scripts/actions';
import {WEB_COMPANION_SCRIPT_ATTACHMENTS_DIFF} from './scripts/attachments-diff';
import {WEB_COMPANION_SCRIPT_BOOTSTRAP} from './scripts/bootstrap';
import {WEB_COMPANION_SCRIPT_MARKDOWN} from './scripts/markdown';
import {WEB_COMPANION_SCRIPT_MESSAGES} from './scripts/messages';
import {WEB_COMPANION_SCRIPT_PANELS} from './scripts/panels';
import {WEB_COMPANION_SCRIPT_RENDERERS} from './scripts/renderers';
import {WEB_COMPANION_SCRIPT_SSE} from './scripts/sse';
import {WEB_COMPANION_SCRIPT_STATE} from './scripts/state';
import {WEB_COMPANION_SCRIPT_STATUS} from './scripts/status';
import {WEB_COMPANION_SCRIPT_VOICE} from './scripts/voice';
import {WEB_COMPANION_CONTROL_STYLES} from './styles/controls';
import {WEB_COMPANION_LAYOUT_STYLES} from './styles/layout';
import {WEB_COMPANION_MESSAGE_STYLES} from './styles/messages';
import {WEB_COMPANION_TOKEN_STYLES} from './styles/tokens';

/**
 * Giao diện HTML/CSS/JS tự chứa cho Cosmew Local Web Companion (ADR 0190).
 *
 * Các bất biến bảo mật:
 * - Không dùng bất kỳ script, stylesheet, font hay URL CDN bên ngoài nào.
 * - Dùng nonce CSP động cho thẻ style và script nội tuyến (không dùng 'unsafe-inline').
 * - Không nhúng bearer token vào HTML; chỉ đọc `#token=` từ phân đoạn URL một lần,
 *   xóa ngay bằng `history.replaceState`, đổi lấy cookie session HttpOnly
 *   SameSite=Strict, và chỉ giữ token fallback trong bộ nhớ closure.
 * - Dùng `fetch()` streaming kèm credentials / header Authorization cho SSE (không dùng `?token=`).
 * - Chỉ render toàn bộ văn bản và Markdown qua DOM API (`createElement` + `textContent`).
 */
export interface RenderWebCompanionHtmlOptions {
  scriptNonce?: string;
  styleNonce?: string;
}

const NONCE_PATTERN = /^[A-Za-z0-9+/=-]{16,128}$/;

function sanitizeNonce(value: string | undefined): string | undefined {
  if (!value) return undefined;
  return NONCE_PATTERN.test(value) ? value : undefined;
}

const WEB_COMPANION_STYLES = [
  WEB_COMPANION_TOKEN_STYLES,
  WEB_COMPANION_LAYOUT_STYLES,
  WEB_COMPANION_MESSAGE_STYLES,
  WEB_COMPANION_CONTROL_STYLES,
].join('\n');

const WEB_COMPANION_SCRIPT = [
  WEB_COMPANION_SCRIPT_STATE,
  WEB_COMPANION_SCRIPT_MARKDOWN,
  WEB_COMPANION_SCRIPT_STATUS,
  WEB_COMPANION_SCRIPT_MESSAGES,
  WEB_COMPANION_SCRIPT_RENDERERS,
  WEB_COMPANION_SCRIPT_PANELS,
  WEB_COMPANION_SCRIPT_ACTIONS,
  WEB_COMPANION_SCRIPT_ATTACHMENTS_DIFF,
  WEB_COMPANION_SCRIPT_VOICE,
  WEB_COMPANION_SCRIPT_SSE,
  WEB_COMPANION_SCRIPT_BOOTSTRAP,
].join('\n\n');

export function renderWebCompanionHtml(options: RenderWebCompanionHtmlOptions = {}): string {
  const scriptNonce = sanitizeNonce(options.scriptNonce);
  const styleNonce = sanitizeNonce(options.styleNonce);
  const styleAttr = styleNonce ? ` nonce="${styleNonce}"` : '';
  const scriptAttr = scriptNonce ? ` nonce="${scriptNonce}"` : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Cosmew · Local Web Companion</title>
<style${styleAttr}>
${WEB_COMPANION_STYLES}
</style>
</head>
<body>
${WEB_COMPANION_BODY_MARKUP}

<script${scriptAttr}>
${WEB_COMPANION_SCRIPT}
</script>
</body>
</html>
`;
}
