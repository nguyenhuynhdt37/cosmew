import type {PermissionModeId} from './cosmew-theme';
import {
  POLICY_SCENARIOS,
  TOOL_DISPATCHER_STAGES,
  bi,
  type EvaluatedStage,
  type PolicyEvaluation,
  type PolicyScenarioId,
  type PolicyScenarioMeta,
  type PolicyVerdict,
  type StageStatus,
  type ToolDispatcherStageDef,
} from './policy-playground-data';
import {PUBLIC_CONTRACT_VERSION, type Locale} from './site-config';

export {
  POLICY_SCENARIOS,
  TOOL_DISPATCHER_STAGES,
  type EvaluatedStage,
  type PolicyEvaluation,
  type PolicyScenarioId,
  type PolicyScenarioMeta,
  type PolicyVerdict,
  type StageStatus,
  type ToolDispatcherStageDef,
};

type StageNote = {readonly status: StageStatus; readonly detail: Record<Locale, string>};
type StageOverrides = Partial<Record<ToolDispatcherStageDef['id'], StageNote>>;

const BASE_STAGES: Record<ToolDispatcherStageDef['id'], StageNote> = {
  validate: {status: 'pass', detail: bi('Input schema validated.', 'Schema tham số hợp lệ.')},
  normalize: {
    status: 'pass',
    detail: bi('Canonical path verified against workspace roots.', 'Đường dẫn chuẩn hoá khớp workspace.'),
  },
  hooks: {
    status: 'pass',
    detail: bi('Trusted PreToolUse hooks inspected call.', 'PreToolUse hooks tin cậy đã kiểm tra.'),
  },
  policy: {
    status: 'pass',
    detail: bi('Evaluated deny > ask > allow > mode.', 'Đã đánh giá deny > ask > allow > mode.'),
  },
  approval: {status: 'skip', detail: bi('Skipped.', 'Bỏ qua.')},
  revalidate: {status: 'skip', detail: bi('Skipped after refusal.', 'Bỏ qua sau khi từ chối.')},
  execute: {status: 'skip', detail: bi('No side effect executed.', 'Không thực thi thay đổi nào.')},
  redact: {status: 'skip', detail: bi('No tool output produced.', 'Không có đầu ra công cụ.')},
  record: {
    status: 'pass',
    detail: bi('Recorded decision in SQLite v17 tool_audit.', 'Ghi quyết định vào tool_audit (SQLite v17).'),
  },
};

function buildSteps(overrides: StageOverrides): readonly EvaluatedStage[] {
  return TOOL_DISPATCHER_STAGES.map(stage => {
    const picked = overrides[stage.id] ?? BASE_STAGES[stage.id];
    return {stage, status: picked.status, detail: picked.detail};
  });
}

function makeDenied(
  scenario: PolicyScenarioMeta,
  mode: PermissionModeId,
  sandboxEnabled: boolean,
  headline: Record<Locale, string>,
  explanation: Record<Locale, string>,
  overrides: StageOverrides,
): PolicyEvaluation {
  return {scenario, mode, sandboxEnabled, verdict: 'deny', headline, explanation, steps: buildSteps(overrides)};
}

/** Đánh giá tình huống bảo mật thực tế qua đúng 9 chặng bất biến của ToolDispatcher. */
export function evaluatePolicyScenario(
  scenarioId: PolicyScenarioId,
  mode: PermissionModeId,
  sandboxEnabled: boolean,
): PolicyEvaluation {
  const scenario = POLICY_SCENARIOS.find(item => item.id === scenarioId) ?? POLICY_SCENARIOS[0]!;

  if (scenarioId === 'secret-read') {
    return makeDenied(
      scenario,
      mode,
      sandboxEnabled,
      bi('Hard-blocked at 04 Policy (SECRET_FILE_RULES)', 'Bị chặn cứng tại 04 Quy tắc (SECRET_FILE_RULES)'),
      bi(
        'Default sensitive paths (~/.ssh, ~/.aws, keychains, ~/.cosmew) are always denied before any prompt or file read, regardless of mode.',
        'Đường dẫn nhạy cảm mặc định (~/.ssh, ~/.aws, keychain, ~/.cosmew) luôn bị chặn trước bước hỏi quyền hay đọc tệp, bất kể chế độ nào.',
      ),
      {
        normalize: {
          status: 'pass',
          detail: bi('Expanded ~ -> /Users/dev/.ssh/id_rsa.', 'Chuẩn hoá ~ -> /Users/dev/.ssh/id_rsa.'),
        },
        policy: {
          status: 'deny',
          detail: bi(
            'Matched hard deny SECRET_FILE_RULES (~/.ssh). Refused before content oracle.',
            'Khớp luật chặn cứng SECRET_FILE_RULES (~/.ssh).',
          ),
        },
        approval: {
          status: 'skip',
          detail: bi('Deny rules never prompt the user.', 'Luật deny không bao giờ mở hộp thoại hỏi.'),
        },
        execute: {status: 'skip', detail: bi('File was never opened or read.', 'Tệp không bao giờ bị mở hoặc đọc.')},
      },
    );
  }

  if (scenarioId === 'workspace-edit') {
    if (mode === 'plan') {
      return makeDenied(
        scenario,
        mode,
        sandboxEnabled,
        bi('Denied in /plan read-only mode', 'Từ chối trong chế độ chỉ đọc /plan'),
        bi(
          'Plan mode blocks all file mutations before allow rules or prompts so you can explore safely.',
          'Chế độ Plan chặn mọi thao tác sửa tệp trước cả allow rule hoặc hộp thoại hỏi để khảo sát an toàn.',
        ),
        {
          policy: {
            status: 'deny',
            detail: bi('plan mode rejects Edit before allow rules.', 'Chế độ plan từ chối Edit trước allow rule.'),
          },
          execute: {status: 'skip', detail: bi('Workspace file untouched.', 'Tệp trong workspace giữ nguyên.')},
        },
      );
    }
    const auto = mode === 'acceptEdits';
    return {
      scenario,
      mode,
      sandboxEnabled,
      verdict: auto ? 'allow' : 'ask',
      headline: auto
        ? bi('Auto-approved inside workspace (acceptEdits)', 'Tự duyệt trong workspace (acceptEdits)')
        : bi('Prompts before editing file (default mode)', 'Hỏi xác nhận trước khi sửa tệp (chế độ default)'),
      explanation: auto
        ? bi(
            'acceptEdits pre-approves edits inside trusted working directories while keeping .git, .cosmew, secret files, and shell commands protected.',
            'acceptEdits tự duyệt sửa tệp trong thư mục tin cậy, nhưng vẫn bảo vệ .git, .cosmew, tệp bí mật và lệnh shell.',
          )
        : bi(
            'Default mode previews the unified diff and asks once / acceptEdits / session / deny before writing.',
            'Chế độ default hiển thị diff và hỏi duyệt (1 lần / chuyển acceptEdits / cả phiên / từ chối) trước khi ghi.',
          ),
      steps: buildSteps({
        validate: {
          status: 'pass',
          detail: bi('Verified edit hunk + prior ReadLedger entry.', 'Xác thực đoạn sửa + ReadLedger.'),
        },
        policy: {
          status: 'pass',
          detail: auto
            ? bi(
                'No deny rule; acceptEdits grants in-workspace edit.',
                'Không vướng deny; acceptEdits cho phép sửa trong workspace.',
              )
            : bi(
                'No allow rule; escalated to interactive approval.',
                'Chưa có allow rule; chuyển sang bước hỏi duyệt.',
              ),
        },
        approval: auto
          ? {status: 'skip', detail: bi('Pre-approved by acceptEdits mode.', 'Được duyệt sẵn nhờ chế độ acceptEdits.')}
          : {
              status: 'ask',
              detail: bi(
                'Shows Edit file diff: 1. Yes · 2. acceptEdits · 3. Session · 4. No.',
                'Hiển thị diff: 1. Có · 2. acceptEdits · 3. Phiên · 4. Không.',
              ),
            },
        revalidate: {
          status: 'pass',
          detail: bi(
            'Re-checked symlink and mtime against TOCTOU swap.',
            'Kiểm lại symlink và mtime chống tráo tệp TOCTOU.',
          ),
        },
        execute: {
          status: 'pass',
          detail: bi(
            'Atomic write applied + checkpoint saved for /undo.',
            'Ghi nguyên tử hoàn tất + lưu checkpoint cho /undo.',
          ),
        },
        redact: {
          status: 'pass',
          detail: bi('Redacted receipt and diagnostics.', 'Đã lọc bí mật cho biên nhận và chẩn đoán.'),
        },
        record: {
          status: 'pass',
          detail: bi(
            `Committed receipt & audit (Contract v${PUBLIC_CONTRACT_VERSION}).`,
            `Lưu biên nhận & audit (Contract v${PUBLIC_CONTRACT_VERSION}).`,
          ),
        },
      }),
    };
  }

  if (scenarioId === 'bash-test') {
    if (mode === 'plan') {
      return makeDenied(
        scenario,
        mode,
        sandboxEnabled,
        bi('Shell execution blocked in /plan mode', 'Chặn chạy lệnh shell trong chế độ /plan'),
        bi(
          'Plan mode denies all exec_command calls regardless of sandbox state or allow rules.',
          'Chế độ Plan từ chối mọi lệnh exec_command bất kể trạng thái sandbox hay allow rule.',
        ),
        {policy: {status: 'deny', detail: bi('plan mode rejects shell execution.', 'Chế độ plan từ chối chạy shell.')}},
      );
    }
    return {
      scenario,
      mode,
      sandboxEnabled,
      verdict: 'ask',
      headline: sandboxEnabled
        ? bi('Asks permission, then runs inside OS Sandbox', 'Hỏi quyền rồi chạy trong OS Sandbox')
        : bi(
            'Asks permission (Sandbox OFF by default — ADR 0081)',
            'Hỏi quyền chạy lệnh (Sandbox TẮT mặc định — ADR 0081)',
          ),
      explanation: sandboxEnabled
        ? bi(
            'macOS Seatbelt / Linux Bubblewrap restricts writes to workspace + TMPDIR, hides ~/.ssh & ~/.cosmew, and routes network through the domain-gated loopback proxy. Failing sandbox never falls back.',
            'macOS Seatbelt / Linux Bubblewrap giới hạn ghi trong workspace + TMPDIR, ẩn ~/.ssh & ~/.cosmew và ép mạng qua loopback proxy lọc domain. Sandbox lỗi sẽ dừng chứ không hạ xuống chạy trần.',
          )
        : bi(
            'By default sandbox.enabled is false; even in acceptEdits, shell commands without an explicit allow rule still prompt with a /sandbox hint.',
            'Mặc định sandbox.enabled là false; ngay cả ở acceptEdits, lệnh shell chưa có allow rule vẫn hỏi xác nhận kèm gợi ý /sandbox.',
          ),
      steps: buildSteps({
        policy: {
          status: 'pass',
          detail: bi(
            'Shell commands require approval in default & acceptEdits.',
            'Lệnh shell cần hỏi duyệt ở cả default và acceptEdits.',
          ),
        },
        approval: {
          status: 'ask',
          detail: sandboxEnabled
            ? bi(
                'Prompt shows OS Sandbox active (once / session / always / deny).',
                'Hộp thoại báo đang bật OS Sandbox (1 lần / phiên / luôn / từ chối).',
              )
            : bi(
                'Prompt shows "Sandbox off · /sandbox to enable" (once / session / always / deny).',
                'Hộp thoại báo "Sandbox off · /sandbox to enable" (1 lần / phiên / luôn / từ chối).',
              ),
        },
        revalidate: {
          status: 'pass',
          detail: bi(
            'Re-checked cwd and revoked-grant state before spawn.',
            'Kiểm lại cwd và trạng thái grant trước khi chạy.',
          ),
        },
        execute: {
          status: 'pass',
          detail: sandboxEnabled
            ? bi(
                'Spawned inside Seatbelt / bwrap + loopback proxy; scratch HOME isolated.',
                'Chạy trong Seatbelt / bwrap + loopback proxy; cô lập HOME tạm.',
              )
            : bi(
                'Spawned on host with sanitized env (HOST_ENV_EXCLUDED stripped).',
                'Chạy trên host sau khi lọc bỏ biến môi trường nhạy cảm.',
              ),
        },
        redact: {
          status: 'pass',
          detail: bi(
            'Bounded capture & redacted secrets from output.',
            'Cắt ngưỡng an toàn và che bí mật trong đầu ra.',
          ),
        },
      }),
    };
  }

  if (scenarioId === 'secret-write') {
    const isPlan = mode === 'plan';
    return {
      scenario,
      mode,
      sandboxEnabled,
      verdict: isPlan ? 'deny' : 'ask',
      headline: isPlan
        ? bi('Hard-denied in /plan mode', 'Từ chối cứng trong chế độ /plan')
        : bi(
            'Always prompts — even under acceptEdits (ADR 0191)',
            'Luôn hỏi xác nhận — kể cả khi bật acceptEdits (ADR 0191)',
          ),
      explanation: isPlan
        ? bi(
            'Plan mode blocks every write, including secret-named files inside the workspace.',
            'Chế độ Plan từ chối mọi thao tác ghi, kể cả tệp bí mật trong workspace.',
          )
        : bi(
            'Writes to secret-named files (.env*, *.pem, credentials.*) trigger secret-file-write protection: acceptEdits and allow rules cannot bypass this prompt.',
            'Ghi vào tệp mang tên bí mật (.env*, *.pem, credentials.*) kích hoạt bảo vệ secret-file-write: acceptEdits và allow rule không thể bỏ qua bước hỏi.',
          ),
      steps: buildSteps({
        normalize: {
          status: 'pass',
          detail: bi('Resolved canonical path to <workspace>/.env.local.', 'Chuẩn hoá thành <workspace>/.env.local.'),
        },
        policy: isPlan
          ? {
              status: 'deny',
              detail: bi(
                'plan mode denies writes before secret-file prompt.',
                'Chế độ plan từ chối ghi trước bước hỏi tệp bí mật.',
              ),
            }
          : {
              status: 'ask',
              detail: bi(
                'Flagged secret-file-write (ADR 0191); ignores acceptEdits & allow rules.',
                'Gắn cờ secret-file-write (ADR 0191); bỏ qua acceptEdits & allow rule.',
              ),
            },
        approval: isPlan
          ? {status: 'skip', detail: bi('Skipped under plan mode.', 'Bỏ qua ở chế độ plan.')}
          : {
              status: 'ask',
              detail: bi('Mandatory interactive confirmation required.', 'Bắt buộc người dùng xác nhận trực tiếp.'),
            },
        revalidate: isPlan
          ? BASE_STAGES.revalidate
          : {
              status: 'pass',
              detail: bi('Verified target unchanged before write.', 'Kiểm lại đường dẫn không bị tráo.'),
            },
        execute: isPlan
          ? BASE_STAGES.execute
          : {
              status: 'pass',
              detail: bi('Written only after explicit user approval.', 'Chỉ ghi sau khi người dùng duyệt tường minh.'),
            },
        redact: isPlan
          ? BASE_STAGES.redact
          : {
              status: 'pass',
              detail: bi(
                'Secret contents redacted from transcript & logs.',
                'Nội dung bí mật được che khỏi transcript & log.',
              ),
            },
      }),
    };
  }

  const isPlan = mode === 'plan';
  return {
    scenario,
    mode,
    sandboxEnabled,
    verdict: isPlan ? 'deny' : 'ask',
    headline: isPlan
      ? bi('Untrusted allow ignored; /plan still blocks', 'Bỏ qua allow lạ; chế độ /plan vẫn chặn')
      : bi(
          'Widening rules ignored until SHA-256 hash is approved',
          'Bỏ qua mọi luật nới quyền cho tới khi duyệt đúng SHA-256',
        ),
    explanation: bi(
      'Repository .cosmew/settings.json is untrusted data. Tightening rules (deny/ask/sandbox on) apply immediately, while any allow rule or acceptEdits is ignored until you approve the exact SHA-256 hash.',
      'Tệp .cosmew/settings.json trong repo là dữ liệu không tin cậy. Luật siết (deny/ask/bật sandbox) áp dụng ngay, còn allow rule hay acceptEdits bị bỏ qua tới khi bạn duyệt đúng mã băm SHA-256.',
    ),
    steps: buildSteps({
      normalize: {
        status: 'pass',
        detail: bi(
          'Computed SHA-256 digest of .cosmew/settings.json.',
          'Tính mã băm SHA-256 của .cosmew/settings.json.',
        ),
      },
      hooks: {
        status: 'pass',
        detail: bi('Untrusted repo hooks blocked from executing.', 'Chặn thực thi mọi hook đến từ repo chưa duyệt.'),
      },
      policy: isPlan
        ? {
            status: 'deny',
            detail: bi(
              'Ignored repo allow:["Bash(*)"]; plan mode denies.',
              'Bỏ qua allow:["Bash(*)"] từ repo; chế độ plan từ chối.',
            ),
          }
        : {
            status: 'ask',
            detail: bi(
              'Stripped unapproved allow:["Bash(*)"] — only tightening rules merged.',
              'Loại bỏ allow:["Bash(*)"] chưa duyệt — chỉ giữ luật siết chặt.',
            ),
          },
      approval: isPlan
        ? {status: 'skip', detail: bi('Skipped under plan mode.', 'Bỏ qua trong chế độ plan.')}
        : {
            status: 'ask',
            detail: bi(
              'Trust dialog lists exact loosened permissions; any edit invalidates hash.',
              'Hộp thoại tin cậy liệt kê quyền được nới; sửa tệp phải duyệt lại SHA-256.',
            ),
          },
    }),
  };
}
