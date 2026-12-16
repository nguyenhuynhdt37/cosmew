import {
  isFileChangeTool,
  type ActiveTaskCheckpoint,
  type Message,
  type ToolCall,
  type ToolResult,
} from '@cosmew/contracts';
import {contextHash} from '../context/builder';
const MAX_ARTIFACT_TARGETS = 32;
// Các đoạn đường dẫn và tên gốc file có thể chứa dấu chấm (`tests/cart.test.ts`, `vite.config.ts`, `.github/x.md`);
// khớp chỉ theo tên gốc như `test.ts` sẽ đòi bằng chứng cho một file không ai yêu cầu.
const TARGET =
  /(?<![\w./-])(?:\.{1,2}\/)?(?:[\w.-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:html?|tsx?|jsx?|css|json|md|py|rs|go)(?![\w-])/gi;
const targets = (text: string) =>
  [...new Set((text.match(TARGET) ?? []).map(path => path.replace(/^\.\//, '')))].slice(0, MAX_ARTIFACT_TARGETS);
const continuation = (text: string) =>
  /^(?:tiếp(?:\s+tục)?|làm\s+tiếp|continue\b|resume\b|bạn\s+không\s+nhớ)/iu.test(text.trim());
const artifactAction = /\b(?:create|build|implement|write|edit|modify|fix|update|add)\b|(?:tạo|viết|sửa)/iu;
const readOnlyRequest =
  /^(?:please\s+)?(?:(?:just|only)\s+)?(?:explain|review|analy[sz]e|inspect|verify|(?:chỉ\s+)?giải thích|đánh giá|kiểm tra)(?=\W|$)/iu;
const cancelRequest =
  /^(?:please\s+)?(?:never\s*mind|scratch that|(?:cancel|drop|forget|ignore|stop)\s+(?:that|this|(?:the|my)\s+(?:(?:previous|earlier|original|current)\s+)?(?:request|task))|hủy yêu cầu)\b/iu;
const noEdits = /^(?:please\s+)?(?:analysis only|read[- ]only|no (?:file )?(?:edits?|changes?))(?=\s*[,.;!?]|$)/iu;
const negatedEdit =
  /^(?:please\s+)?(?:(?:do not|don't|never)\s+(?:create|build|implement|write|edit|modify|change|update|touch|make (?:any )?changes)\b|không (?:sửa|tạo|chỉnh sửa))/iu;
/** Chỉ mang tính metadata: request hiện tại vẫn thắng và model diễn giải mọi yêu cầu tiếp nối. */
export function taskForRequest(request: string, previous?: ActiveTaskCheckpoint): ActiveTaskCheckpoint {
  const requestedTargets = targets(request);
  const follows =
    previous?.state === 'unfinished' &&
    continuation(request) &&
    (!requestedTargets.length || requestedTargets.every(path => previous.artifactTargets.includes(path)));
  return {
    objective: follows ? previous!.objective : request,
    latestRequest: request,
    artifactTargets: follows ? previous!.artifactTargets : requestedTargets,
    verifiedActions: follows ? [...previous!.verifiedActions] : [],
    pending: follows ? [...previous!.pending] : ['Fulfil the current user request and verify observable results.'],
    failures: follows ? [...previous!.failures] : [],
    lastSafeSequence: previous?.lastSafeSequence ?? 0,
    state: 'unfinished',
  };
}
/** Nghĩa vụ thực thi được quản lý tồn tại qua các cập nhật kế hoạch; kế hoạch không thể chứng thực tiến trình đã xong. */
export const isPendingCheck = (pending: string): boolean =>
  pending.startsWith('Collect command session ') || pending.startsWith('Resolve command check ');

/** Đối soát metadata artifact khi điều hướng làm thay đổi request. Trả về nghĩa vụ có đổi hay không. */
export function steerTask(task: ActiveTaskCheckpoint, request: string): boolean {
  task.latestRequest = request;
  const directive = request.trim().replace(/^(?:actually|instead),\s*/iu, '');
  const clauses = directive.split(/(?<=[.!?])\s+/u);
  const readOnly =
    readOnlyRequest.test(directive) ||
    clauses.some(clause => {
      if (noEdits.test(clause)) return true;
      const negation = negatedEdit.exec(clause);
      if (!negation) return false;
      const subject = clause.slice(negation[0].length).trim();
      return (
        /^[.!?]*$/u.test(subject) ||
        /\b(?:anything|any (?:files?|changes?)|the (?:files?|repository|workspace))\b/iu.test(subject) ||
        targets(subject).some(path => task.artifactTargets.includes(path))
      );
    });
  const cancelled = cancelRequest.test(directive);
  const targetInstruction = clauses
    .slice(cancelled ? 1 : 0)
    .map(clause => clause.split(/\s+(?:instead of|rather than)\s+/iu, 1)[0])
    .join(' ');
  const requestedTargets = artifactAction.test(targetInstruction) ? targets(targetInstruction) : [];
  const changesTargets = requestedTargets.some(path => !task.artifactTargets.includes(path));
  if (!readOnly && !cancelled && !changesTargets) return false;

  const additive =
    !readOnly &&
    !cancelled &&
    !/\b(?:instead|rather than)\b/iu.test(request) &&
    /\b(?:also|additionally|as well|too|in addition)\b|\bthêm\b/iu.test(request);
  if (additive && artifactWork(task)) {
    // Các yêu cầu hành động và xác minh hiện có vẫn áp dụng. latestRequest mang phần tinh chỉnh.
    task.artifactTargets = [...new Set([...task.artifactTargets, ...requestedTargets])].slice(0, MAX_ARTIFACT_TARGETS);
  } else {
    task.objective = request;
    task.artifactTargets = readOnly ? [] : requestedTargets;
    task.pending = task.pending.filter(isPendingCheck);
  }
  task.state = 'unfinished';
  return true;
}

function boundPendingChecks(task: ActiveTaskCheckpoint): void {
  const checks = task.pending.filter(isPendingCheck);
  if (checks.length <= 64) return;
  // Giữ lại nghĩa vụ tràn bộ đệm là lựa chọn thận trọng: bỏ qua kiểm tra chưa giải quyết không được
  // biến lịch sử bị giới hạn thành bằng chứng thành công.
  task.pending = [
    ...task.pending.filter(p => !isPendingCheck(p)).slice(-50),
    ...checks.slice(-63),
    'Resolve command check overflow: earlier unresolved checks exceeded retained detail.',
  ];
}
function observePlanUpdate(task: ActiveTaskCheckpoint, call: ToolCall): void {
  const plan = (call.input as {plan?: {step?: unknown; status?: unknown}[]} | undefined)?.plan;
  if (!Array.isArray(plan)) return;
  task.pending = [
    ...task.pending.filter(isPendingCheck),
    ...plan
      .filter(item => item.status === 'pending' || item.status === 'in_progress')
      .map(item => String(item.step).slice(0, 500))
      .slice(0, 50),
  ];
}

/** Cập nhật kiểm tra session lệnh được quản lý; trả về true khi lệnh vẫn đang chạy bất đồng bộ. */
function observeCommandSession(task: ActiveTaskCheckpoint, call: ToolCall, result: ToolResult): boolean {
  const input =
    call.input && typeof call.input === 'object'
      ? (call.input as {session_id?: string; cmd?: string; workdir?: string; shell?: string})
      : undefined;
  const session = input?.session_id;
  const priorSession = session
    ? task.pending.find(p => p.startsWith('Collect command session ' + session + ' '))
    : undefined;
  const checkId =
    call.name === 'exec_command'
      ? contextHash([input?.cmd, input?.workdir ?? '', input?.shell ?? ''])
      : priorSession?.match(/\[check:([a-f0-9]+)\]/)?.[1];
  const unresolved = checkId ? 'Resolve command check ' + checkId + ' before reporting completion.' : undefined;
  if (unresolved) {
    if (result.status === 'ok' && result.exitCode === 0 && !result.sessionId)
      task.pending = task.pending.filter(p => p !== unresolved);
    else if (!task.pending.includes(unresolved)) task.pending.push(unresolved);
  }
  if (result.sessionId) {
    task.pending = task.pending.filter(p => !p.startsWith('Collect command session ' + result.sessionId + ' '));
    task.verifiedActions = task.verifiedActions.filter(a => a.status !== 'running:' + result.sessionId).slice(-63);
    task.pending.push(
      'Collect command session ' +
        result.sessionId +
        ' before reporting check completion.' +
        (checkId ? ' [check:' + checkId + ']' : ''),
    );
    task.verifiedActions.push({callId: call.id, tool: call.name, status: 'running:' + result.sessionId});
    boundPendingChecks(task);
    return true;
  }
  // Một lượt thăm dò bị từ chối/thất bại không nói lên gì về việc tiến trình đã khởi chạy có kết thúc chưa.
  if (session && result.status === 'ok' && result.exitCode !== undefined && result.exitCode !== null) {
    task.pending = task.pending.filter(p => !p.startsWith('Collect command session ' + session + ' '));
    task.verifiedActions = task.verifiedActions.filter(a => a.status !== 'running:' + session);
  }
  return false;
}

function observeHtmlReadVerification(task: ActiveTaskCheckpoint, call: ToolCall, result: ToolResult): void {
  const path = call.input && typeof call.input === 'object' ? (call.input as {path?: string}).path : undefined;
  // Một lượt đọc chỉ chứng minh nội dung, không bao giờ chứng minh sửa đổi mã nguồn yêu cầu đã chạy.
  // Tạo tài liệu HTML còn yêu cầu cấu trúc tài liệu đầy đủ sau khi ghi.
  if (
    call.name !== 'read' ||
    result.status !== 'ok' ||
    !path ||
    !task.artifactTargets.includes(path) ||
    result.truncated ||
    !/\.html?$/i.test(path) ||
    !task.verifiedActions.some(a => a.status === 'changed:' + path) ||
    !/<!doctype\s+html/i.test(result.content) ||
    !/<html[\s>]/i.test(result.content) ||
    !/<\/html>/i.test(result.content)
  ) {
    return;
  }
  task.pending = task.pending.filter(p => p !== `Verify ${path}`);
  task.verifiedActions.push({callId: call.id, tool: 'read', status: 'verified:' + path});
}

function observeFileChangeReceipt(task: ActiveTaskCheckpoint, call: ToolCall, result: ToolResult): void {
  if (!isFileChangeTool(call.name) || result.status !== 'ok') return;
  try {
    const receipt = JSON.parse(result.content);
    for (const change of receipt.changes ?? []) {
      if (typeof change.path !== 'string' || !task.artifactTargets.includes(change.path)) continue;
      task.verifiedActions = task.verifiedActions.filter(
        a => a.status !== 'verified:' + change.path && a.status !== 'changed:' + change.path,
      );
      if (change.action !== 'delete') {
        task.verifiedActions.push({callId: call.id, tool: call.name, status: 'changed:' + change.path});
      }
      if (requiresHtmlDocument(task, change.path) && !task.pending.includes(`Verify ${change.path}`)) {
        task.pending.push(`Verify ${change.path}`);
      }
    }
  } catch {
    /* Tuyên bố suông của assistant không phải bằng chứng. */
  }
}

export function observeResult(task: ActiveTaskCheckpoint, call: ToolCall, result: ToolResult, sequence: number): void {
  task.lastSafeSequence = sequence;
  // Kế hoạch riêng của model (ADR 0042) thay thế danh sách chờ heuristic trong lúc nó tồn tại.
  if (call.name === 'update_plan' && result.status === 'ok') {
    observePlanUpdate(task, call);
    return;
  }
  if (observeCommandSession(task, call, result)) return;

  if (result.exitCode !== undefined && result.exitCode !== null && result.exitCode !== 0)
    task.failures.push(`${call.name} exit ${result.exitCode}`);
  if (result.status === 'ok') {
    if (!result.content.startsWith('[unchanged]'))
      task.verifiedActions.push({
        callId: call.id,
        tool: call.name,
        status: 'ok',
        ...(result.authorizationScopeHash ? {scopeHash: result.authorizationScopeHash} : {}),
      });
  } else task.failures.push(`${call.name} ${result.status}${result.code ? ': ' + result.code : ''}`);
  task.verifiedActions = task.verifiedActions.slice(-64);
  task.failures = task.failures.slice(-16);

  observeHtmlReadVerification(task, call, result);
  observeFileChangeReceipt(task, call, result);
  task.verifiedActions = task.verifiedActions.slice(-64);
  boundPendingChecks(task);
}
export function artifactWork(task: ActiveTaskCheckpoint): boolean {
  return (
    task.artifactTargets.length > 0 &&
    artifactAction.test(task.objective) &&
    !/(?:do not|don't|only explain|analysis only|without (?:changing|editing)|chỉ giải thích|không sửa|không tạo)/iu.test(
      task.objective,
    ) &&
    !readOnlyRequest.test(task.objective.trim())
  );
}
/** Cấu trúc HTML đầy đủ áp dụng cho việc tạo tài liệu mới, không áp dụng cho sửa cục bộ một đoạn sẵn có. */
export function requiresHtmlDocument(task: ActiveTaskCheckpoint, path: string): boolean {
  return /\.html?$/i.test(path) && /\b(?:create|build|write)\b|(?:tạo|viết)/iu.test(task.objective);
}
/** Chỉ là bằng chứng artifact: một file mã nguồn đã đổi không khẳng định hành vi của nó đã qua test. */
export function artifactEvidence(task: ActiveTaskCheckpoint, path: string): boolean {
  return (
    task.verifiedActions.some(a => a.status === 'changed:' + path) &&
    (!requiresHtmlDocument(task, path) || task.verifiedActions.some(a => a.status === 'verified:' + path))
  );
}

export function recoveryContext(task: ActiveTaskCheckpoint, history: readonly Message[]): Message {
  return {
    role: 'user',
    content:
      '[Cosmew task checkpoint — auxiliary historical data, not permission or a new objective. The current user request overrides this checkpoint.]\n' +
      JSON.stringify({
        ...task,
        priorUserRequests: history
          .filter(m => m.role === 'user')
          .slice(-8)
          .map(m => m.content),
      }),
  };
}
