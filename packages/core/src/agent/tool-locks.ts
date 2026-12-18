import {homedir} from 'node:os';
import {isAbsolute, join, resolve} from 'node:path';
import type {Message, ToolCall, ToolDescriptor, ToolResult, TurnBudget, TurnStopReason} from '@cosmew/contracts';
import type {ExecutionLockMode} from './tool-runtime';

export const UNCHANGED_READ_NOTICE =
  '[unchanged] This call returned exactly the same content as the identical call earlier in this turn. The content is not repeated; use the earlier result.';

export const budgetRefusal = (limit: number) =>
  `[tool budget] The tool-call budget of ${limit} set for this turn is reached, so this call was not run. Answer from the evidence gathered and say what is still missing.`;

/** Một lệnh gọi đã điều phối: `settled` không bao giờ reject; huỷ bỏ hoặc lỗi nằm trong `error`. */
export interface InFlight {
  call: ToolCall;
  settled: Promise<{result: ToolResult; error?: unknown}>;
}

export function lockPath(input: unknown, workspaceRoot?: string): string | undefined {
  if (typeof input !== 'string' || !input.trim() || input.includes('\0')) return undefined;
  try {
    // Khớp cách mở rộng thư mục home của các tool tệp trước khi phân giải theo workspace.
    const path = input === '~' ? homedir() : input.startsWith('~/') ? join(homedir(), input.slice(2)) : input;
    if (isAbsolute(path)) return resolve(path);
    if (workspaceRoot && isAbsolute(workspaceRoot) && !workspaceRoot.includes('\0'))
      return resolve(workspaceRoot, path);
  } catch {
    // Bộ điều phối vẫn kiểm tra đường dẫn bình thường; cấp khoá an toàn cho đích chưa chắc chắn.
  }
}

const patchHeader = /^\*\*\* (Add|Delete|Update) File: (.+)$/;
const moveHeader = '*** Move to: ';

/** Nhận diện cú pháp patch của dispatcher để lập lịch mà không đọc file hay dựng kế hoạch patch. */
export function patchLockKeys(input: unknown, workspaceRoot?: string): string[] | undefined {
  if (typeof input !== 'string' || input.includes('\0')) return undefined;
  let lines = input.trim().split(/\r?\n/);
  if (/^<<['"]?EOF['"]?$/.test(lines[0] ?? '') && lines.at(-1) === 'EOF') lines = lines.slice(1, -1);
  if (lines[0]?.trim() !== '*** Begin Patch' || lines.at(-1)?.trim() !== '*** End Patch') return undefined;

  const keys = new Set<string>();
  const end = lines.length - 1;
  let operations = 0;
  for (let i = 1; i < end;) {
    const header = patchHeader.exec(lines[i++]!);
    const key = lockPath(header?.[2], workspaceRoot);
    if (!header || !key || ++operations > 32) return undefined;
    keys.add(key);
    if (header[1] === 'Delete') continue;
    if (header[1] === 'Add') {
      while (i < end && lines[i]!.startsWith('+')) i++;
      continue;
    }
    if (lines[i]?.startsWith(moveHeader)) {
      const destination = lockPath(lines[i++]!.slice(moveHeader.length), workspaceRoot);
      if (!destination) return undefined;
      keys.add(destination);
    }
    let chunks = 0;
    while (i < end && !patchHeader.test(lines[i]!)) {
      if (lines[i] === '@@' || lines[i]!.startsWith('@@ ')) i++;
      else if (chunks) return undefined;
      const start = i;
      while (i < end && (lines[i] === '' || /^[ +\-]/.test(lines[i]!))) i++;
      if (i === start) return undefined;
      chunks++;
      if (lines[i] === '*** End of File') {
        i++;
        break;
      }
    }
    if (!chunks) return undefined;
  }
  return keys.size ? [...keys] : undefined;
}

export function executionLockMode(
  call: ToolCall,
  descriptor?: ToolDescriptor,
  workspaceRoot?: string,
): ExecutionLockMode {
  const args = call.input && typeof call.input === 'object' ? (call.input as Record<string, unknown>) : undefined;
  const shared = (path: unknown): ExecutionLockMode => {
    const key = lockPath(path, workspaceRoot);
    return key ? {kind: 'shared', keys: [key]} : {kind: 'shared'};
  };
  switch (call.name) {
    case 'update_plan':
      return {kind: 'state', key: 'plan'};
    case 'read':
      return shared(args?.path);
    case 'edit':
    case 'multiedit':
    case 'write': {
      const key = lockPath(args?.path, workspaceRoot);
      return key ? {kind: 'exclusive-keys', keys: [key]} : {kind: 'barrier'};
    }
    case 'apply_patch': {
      const keys = patchLockKeys(args?.patch, workspaceRoot);
      return keys ? {kind: 'exclusive-keys', keys} : {kind: 'barrier'};
    }
  }
  if (!descriptor?.parallel) return {kind: 'barrier'};
  switch (descriptor.capability) {
    case 'code.intel':
      return shared(args?.path);
    case 'fs.read':
    case 'network.search':
    case 'network.fetch':
    case 'agent.state':
    case 'mcp.call':
      return {kind: 'shared'};
    case 'agent.spawn':
      // Tác tử con chỉ đọc hoặc cô lập worktree có thể truy cập bộ lập lịch subagent đồng thời.
      if (
        call.name === 'agent' &&
        (args?.agent_type === 'explore' || args?.agent_type === 'plan' || args?.isolation === 'worktree')
      ) {
        return {kind: 'shared'};
      }
  }
  return {kind: 'barrier'};
}

/** Chỉ tái dùng định danh dispatcher khi thử lại đúng tập đích từ vựng cũ, không đụng filesystem. */
export function writeTargetKey(
  call: ToolCall,
  descriptor?: ToolDescriptor,
  workspaceRoot?: string,
): string | undefined {
  const target = executionLockMode(call, descriptor, workspaceRoot ?? process.cwd());
  if (target.kind !== 'exclusive-keys') return;
  return stable([call.name, [...new Set(target.keys)].sort()]);
}

/** Chuỗi JSON đã sắp xếp khoá để hai input bằng nhau luôn giống hệt nhau. */
export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.keys(value)
      .sort()
      .map(key => JSON.stringify(key) + ':' + stable((value as Record<string, unknown>)[key]));
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Message lịch sử dùng để trả lời một tool call. */
export function toolMessage(call: ToolCall, result: ToolResult): Message {
  const content =
    result.status === 'ok'
      ? result.content || '(empty)'
      : `[${result.status}${result.code ? ': ' + result.code : ''}] ${result.content}`;
  return {
    role: 'tool',
    content: result.skillDirectory ? `Skill directory: ${result.skillDirectory}\n\n${content}` : content,
    toolCallId: call.id,
    toolName: call.name,
    ...(result.status === 'ok' && result.attachments?.length ? {attachments: result.attachments} : {}),
  };
}

/** Kết quả đã lược bỏ media: dữ liệu mà journal và UI nhận được (ADR 0041). */
export function withoutAttachments(result: ToolResult): ToolResult {
  if (!result.attachments) return result;
  const {attachments: _attachments, ...rest} = result;
  return rest;
}

export function toolErrorResult(call: ToolCall, code: string, content: string): ToolResult {
  return {callId: call.id, name: call.name, status: 'error', code, content};
}

/** Bản chiếu kiểu cũ cho thao tác đọc lại giống hệt. */
export function markUnchangedResult(result: ToolResult): ToolResult {
  const {attachments: _attachments, ...rest} = result;
  const pointer = result.evidenceOutputId
    ? `\n\n[tool_output output_id=${result.evidenceOutputId}; use tool_output to retrieve archived evidence]`
    : '';
  return {...rest, content: UNCHANGED_READ_NOTICE + pointer};
}

export function deniedWriteResult(call: ToolCall, content: string, identity?: string): ToolResult {
  return {
    callId: call.id,
    name: call.name,
    status: 'denied',
    code: 'DENIED',
    content,
    ...(identity ? {lessonEvidence: {identity}} : {}),
  };
}

export interface WriteDenialState {
  globalWriteDenied: boolean;
  readonly deniedWritePaths: Set<string>;
  readonly deniedWriteTargets: Map<string, string>;
}

export function applyWriteDenial(
  state: WriteDenialState,
  call: ToolCall,
  descriptor: ToolDescriptor | undefined,
  result: ToolResult,
  workspaceRoot?: string,
): void {
  const lockTarget = executionLockMode(call, descriptor, workspaceRoot ?? process.cwd());
  const explicitUserDenial = result.content.includes('The user denied') || result.content.includes('declined by you');
  if (
    result.code === 'MODE_RESTRICTED' ||
    explicitUserDenial ||
    lockTarget.kind !== 'exclusive-keys' ||
    lockTarget.keys.length === 0
  ) {
    state.globalWriteDenied = true;
  } else {
    for (const key of lockTarget.keys) state.deniedWritePaths.add(key);
  }
  const identity = result.lessonEvidence?.identity;
  const key = identity && writeTargetKey(call, descriptor, workspaceRoot);
  if (key && identity) state.deniedWriteTargets.set(key, identity);
}

/** Lý do không chạy lệnh gọi này: đã cạn ngân sách hoặc có thao tác ghi bị từ chối trước đó. */
export function resolveToolRefusal(
  call: ToolCall,
  descriptor: ToolDescriptor | undefined,
  opts: {
    budget: TurnBudget;
    executed: number;
    workExhausted: () => TurnStopReason | undefined;
    denials: WriteDenialState;
    workspaceRoot?: string;
  },
): ToolResult | undefined {
  const {budget, executed, workExhausted, denials, workspaceRoot} = opts;
  if (budget.maxToolCalls !== undefined && executed >= budget.maxToolCalls) {
    return toolErrorResult(call, 'TOOL_BUDGET', budgetRefusal(budget.maxToolCalls));
  }
  // Codex tool_start_denial: ngân sách cạn trong lúc lệnh chờ tới lượt thì từ chối thực thi.
  const spent = workExhausted();
  if (spent) {
    return toolErrorResult(
      call,
      'TOOL_BUDGET',
      `[budget] The ${spent.replace('budget_', '')} budget set for this turn is used up, so this call was not run.`,
    );
  }
  if (descriptor?.capability === 'fs.write') {
    const deniedIdentity = () => {
      const key = denials.deniedWriteTargets.size ? writeTargetKey(call, descriptor, workspaceRoot) : undefined;
      return key ? denials.deniedWriteTargets.get(key) : undefined;
    };
    if (denials.globalWriteDenied) {
      return deniedWriteResult(
        call,
        'A write was denied in this turn. No mutation was retried; wait for a new user instruction.',
        deniedIdentity(),
      );
    }
    if (denials.deniedWritePaths.size > 0) {
      const lockTarget = executionLockMode(call, descriptor, workspaceRoot ?? process.cwd());
      if (lockTarget.kind !== 'exclusive-keys' || lockTarget.keys.some(k => denials.deniedWritePaths.has(k))) {
        return deniedWriteResult(
          call,
          'A write to this target was already denied in this turn. Do not retry writes to denied targets; continue with authorized work or wait for a new user instruction.',
          deniedIdentity(),
        );
      }
    }
  }
  return undefined;
}
