import {HOOK_EVENT_DESCRIPTIONS, type HookEventName, type HookTemplate} from '@cosmew/contracts';

export type HookText = (en: string, vi: string) => string;
export const englishHookText: HookText = en => en;

export function hookScopeLabel(scope: string, t: HookText): string {
  switch (scope) {
    case 'user':
      return t('user', 'người dùng');
    case 'local':
      return t('local', 'cục bộ');
    case 'project':
      return t('project', 'dự án');
    default:
      return scope;
  }
}

const eventDescriptions: Record<HookEventName, string> = {
  PreToolUse: 'Trước khi chạy công cụ',
  PostToolUse: 'Sau khi chạy công cụ',
  PostToolUseFailure: 'Sau khi công cụ chạy thất bại',
  PostToolBatch: 'Khi một nhóm lệnh gọi công cụ đã có kết quả',
  PermissionRequest: 'Trước khi hiện yêu cầu cấp quyền',
  Notification: 'Khi Cosmew phát thông báo',
  Stop: 'Ngay trước khi Cosmew kết thúc lượt',
  SessionStart: 'Khi bắt đầu hoặc mở lại phiên',
  SessionEnd: 'Ngay trước khi phiên kết thúc',
  UserPromptSubmit: 'Khi người dùng gửi lời nhắc',
  PreCompact: 'Trước khi thu gọn ngữ cảnh',
  PostCompact: 'Sau khi thu gọn ngữ cảnh',
  SubagentStart: 'Khi khởi tạo agent phụ',
  SubagentStop: 'Ngay trước khi agent phụ kết thúc lượt',
  Interrupt: 'Khi lượt đang chạy bị ngắt',
  ConfigChange: 'Khi tệp cài đặt hoặc tệp hook thay đổi',
  WorktreeCreate: 'Khi tạo worktree riêng',
  WorktreeRemove: 'Khi xóa worktree riêng',
  PreModelRequest: 'Trước khi gửi yêu cầu tới mô hình',
  PostModelRequest: 'Sau khi mô hình trả kết quả hoặc báo lỗi',
};

export function hookEventDescription(event: HookEventName, t: HookText): string {
  return t(HOOK_EVENT_DESCRIPTIONS[event], eventDescriptions[event]);
}

type TemplateCopy = Pick<HookTemplate, 'name' | 'description' | 'notes'>;

const templateCopies: Readonly<Record<string, TemplateCopy>> = {
  'prettier-format': {
    name: 'Tự định dạng bằng Prettier',
    description: 'Dùng Prettier để định dạng tệp web, JSON và Markdown sau khi Edit hoặc Write.',
    notes:
      'Đọc tool_input.file_path hoặc tool_input.path từ JSON ở stdin rồi chạy npx prettier --write trên các tệp phù hợp.',
  },
  'biome-format': {
    name: 'Kiểm tra và định dạng bằng Biome',
    description: 'Chạy @biomejs/biome check --write trên tệp JS, TS, JSON và CSS đã sửa.',
    notes: 'Định dạng và áp dụng các bản sửa an toàn của Biome lên tệp nguồn đã chỉnh sửa.',
  },
  'ruff-format': {
    name: 'Định dạng Python bằng Ruff',
    description: 'Chạy ruff format trên tệp Python (.py hoặc .pyi) sau khi Edit hoặc Write.',
    notes: 'Bỏ qua nếu tệp đã sửa không phải tệp Python hoặc máy chưa cài Ruff.',
  },
  'gofmt-format': {
    name: 'Định dạng Go bằng gofmt',
    description: 'Chạy gofmt -w để định dạng trực tiếp tệp .go sau khi Edit hoặc Write.',
    notes: 'Chạy gofmt -w trên tệp .go đã sửa.',
  },
  'dangerous-command-guard': {
    name: 'Chặn lệnh nguy hiểm',
    description: 'Chặn lệnh shell có nguy cơ phá hủy dữ liệu trước khi thực thi.',
    notes:
      'Khi phát hiện lệnh nguy hiểm, hook thoát với mã 2 và giải thích qua stderr. onFailure: block chặn thao tác.',
  },
  'protect-sensitive-files': {
    name: 'Bảo vệ tệp nhạy cảm',
    description: 'Chặn ghi vào .env, .env.*, *.pem, *.key, id_rsa và secrets.*.',
    notes:
      'Kiểm tra tool_input.file_path, tool_input.path và đầu mục tệp trong apply_patch. Trả mã thoát 2 nếu gặp tệp nhạy cảm.',
  },
  'typecheck-on-stop': {
    name: 'Kiểm tra kiểu TypeScript trước khi kết thúc',
    description: 'Chạy tsc --noEmit khi có tsconfig.json. Trả kết quả JSON yêu cầu chặn nếu có lỗi kiểu.',
    notes: 'Bỏ qua nếu thiếu tsconfig.json hoặc stop_hook_active là true để tránh lặp vô hạn.',
  },
  'run-tests-gate': {
    name: 'Chạy kiểm thử dự án trước khi kết thúc',
    description: 'Chọn bun test hoặc npm test theo cấu hình dự án rồi chạy trước khi kết thúc lượt.',
    notes: 'Xác định lệnh từ bun.lock, bun.lockb hoặc package.json. Bỏ qua nếu stop_hook_active là true.',
  },
  'desktop-notify-attention': {
    name: 'Thông báo khi cần xác nhận',
    description: 'Thông báo trên macOS bằng osascript hoặc Linux bằng notify-send khi Cosmew cần xác nhận.',
    notes: 'Chạy nền mà không chặn lời nhắc.',
  },
  'desktop-notify-stop': {
    name: 'Thông báo khi lượt hoàn tất',
    description: 'Gửi thông báo trên macOS hoặc Linux khi Cosmew hoàn thành lượt.',
    notes: 'Chạy nền khi lượt hoàn tất.',
  },
  'webhook-notify': {
    name: 'Thông báo qua webhook HTTP',
    description: 'Gửi HTTPS POST bất đồng bộ khi lượt hoàn tất tới Slack, Discord hoặc webhook tùy chỉnh.',
    notes:
      'Thay https://hooks.example.com/cosmew bằng URL webhook. Đặt COSMEW_WEBHOOK_TOKEN hoặc sửa headers và allowedEnvVars. Khi bật sandbox, thêm máy chủ vào sandbox.network.allowedDomains.',
  },
  'git-context-session-start': {
    name: 'Nạp ngữ cảnh Git khi mở phiên',
    description: 'Đưa nhánh Git hiện tại, trạng thái gọn và 5 commit gần nhất vào additionalContext khi mở phiên.',
    notes: 'Stdout văn bản của SessionStart được đính kèm dưới dạng additionalContext.',
  },
  'llm-stop-verification': {
    name: 'Dùng mô hình kiểm tra trước khi kết thúc',
    description: 'Dùng hook lời nhắc để kiểm tra yêu cầu và bước xác minh trước khi kết thúc.',
    notes: 'Đánh giá nhanh dữ liệu sự kiện Stop trước khi kết thúc lượt.',
  },
  'tool-audit-log': {
    name: 'Nhật ký công cụ (JSONL)',
    description:
      'Thêm một dòng JSON chứa thời điểm và toolName vào $TMPDIR/cosmew-hook-audit.jsonl sau mỗi lần gọi công cụ.',
    notes: 'Ghi nền vào ${TMPDIR:-/tmp}/cosmew-hook-audit.jsonl để các lần gọi công cụ có thể tiếp tục.',
  },
};

export function hookTemplateCopy(template: HookTemplate, t: HookText): TemplateCopy {
  const translated = templateCopies[template.id];
  if (!translated) return template;
  return {
    name: t(template.name, translated.name),
    description: t(template.description, translated.description),
    notes: template.notes ? t(template.notes, translated.notes ?? template.notes) : undefined,
  };
}

const templateRequirements: ReadonlyMap<string, string> = new Map([
  ['node or jq', 'node hoặc jq'],
  ['node, jq, or python3', 'node, jq hoặc python3'],
  ['node or python3', 'node hoặc python3'],
  ['tsc or npx', 'tsc hoặc npx'],
  ['bun or npm', 'bun hoặc npm'],
  ['osascript (macOS) or notify-send (Linux)', 'osascript (macOS) hoặc notify-send (Linux)'],
  ['COSMEW_WEBHOOK_TOKEN environment variable (optional)', 'biến môi trường COSMEW_WEBHOOK_TOKEN (tùy chọn)'],
  ['node or python3 (optional fallback to sh)', 'node hoặc python3 (có thể dùng sh khi thiếu)'],
]);

export function hookTemplateRequirement(requirement: string, t: HookText): string {
  return t(requirement, templateRequirements.get(requirement) ?? requirement);
}

export function hookPauseNotice(reason: string | undefined, t: HookText): string | undefined {
  return reason === 'Hooks are disabled in plan mode.'
    ? t(reason, 'Hook đã bị tắt trong chế độ lập kế hoạch.')
    : reason;
}

const TRUST_BEFORE_RUN = 'Duyệt mã băm SHA-256 trong /permissions trước khi hook chạy.';

export function hookManagerMessage(message: string, t: HookText): string {
  if (message === 'Removed hook.') return t(message, 'Đã xóa hook.');
  const missing = /^Hook "(.+)" was not found\.$/.exec(message);
  if (missing) return t(message, `Không tìm thấy hook "${missing[1]}".`);

  const scopeMessage = /^(Added|Updated|Enabled|Disabled) (\w+) hook (?:to|in) (user|local|project) settings\.$/.exec(
    message,
  );
  if (scopeMessage) {
    const [, action, event, scope] = scopeMessage;
    const verb = action === 'Added' ? 'thêm' : action === 'Updated' ? 'cập nhật' : action === 'Enabled' ? 'bật' : 'tắt';
    return t(message, `Đã ${verb} hook ${event} trong cài đặt ${hookScopeLabel(scope!, t)}.`);
  }

  const trustMessage =
    /^(Saved|Updated|Enabled) hook (?:to|in) (local|project) settings\. Approve SHA-256 trust in \/permissions before it runs\.$/.exec(
      message,
    );
  if (trustMessage) {
    const [, action, scope] = trustMessage;
    const verb = action === 'Saved' ? 'lưu' : action === 'Updated' ? 'cập nhật' : 'bật';
    return t(message, `Đã ${verb} hook trong cài đặt ${hookScopeLabel(scope!, t)}. ${TRUST_BEFORE_RUN}`);
  }

  const imported =
    /^Imported (\d+) hook\(s\) into (user|local|project) settings(?: \((.*)\))?\.( Approve SHA-256 trust in \/permissions before they run\.)?$/.exec(
      message,
    );
  if (!imported) return message;
  const [, count, scope, details, trust] = imported;
  const suffix = details
    ?.replace(/(\d+) duplicate\(s\) skipped/g, 'bỏ qua $1 mục trùng')
    .replace(/(\d+) failed/g, '$1 mục lỗi');
  return t(
    message,
    `Đã nhập ${count} hook vào cài đặt ${hookScopeLabel(scope!, t)}${suffix ? ` (${suffix})` : ''}.${trust ? ` ${TRUST_BEFORE_RUN}` : ''}`,
  );
}
