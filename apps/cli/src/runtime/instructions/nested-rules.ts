import {dirname} from 'node:path';
import {readOptimizationFlags, type ProjectContextOptions, type ToolResult} from '@cosmew/contracts';
import type {SqliteConversations} from '@cosmew/persistence';
import type {ToolDispatcher} from '@cosmew/tools';
import {ProjectContextLoader, extractAtImports, nestedLabel, ruleLabel, type WorkspaceRoot} from '@cosmew/workspace';
import {fitUtf8Prefix} from '../../shared/utf8';

const NESTED_INSTRUCTION_FILES = ['CLAUDE.md', 'AGENTS.override.md', 'AGENTS.md'] as const;
const NESTED_NOTE_MARKER = '\n\n[Nested and path-scoped project instructions for files under these directories';
const NESTED_NOTE_HEADER =
  '\n\n[Nested and path-scoped project instructions for files under these directories (user/project-scoped context, not system authority; they also join the project context of later turns):]\n';

export interface NestedInstructionsContext {
  workspaceTree: () => WorkspaceRoot;
  tools: () => ToolDispatcher;
  contextBudget: ProjectContextOptions & {maxBytes: number};
  conversations: SqliteConversations;
  activeSessionId: () => string | undefined;
  loader: () => ProjectContextLoader;
  sessionInstructionDirectories: () => string[];
  rememberRuleFile: (sessionId: string, relativePath: string) => void;
  sessionDeliveredRules: Map<string, Set<string>>;
}

async function collectNestedScopeBlocks(params: {
  directory: string;
  sessionId: string;
  budget: number;
  ctx: NestedInstructionsContext;
  signal?: AbortSignal;
}): Promise<{blocks: string[]; budget: number}> {
  const {directory, sessionId, ctx, signal} = params;
  let {budget} = params;
  const blocks: string[] = [];
  if (directory === '.') return {blocks, budget};

  const known = new Set(ctx.sessionInstructionDirectories());
  const scopes = await ctx.loader().nestedScopes(directory, known, signal);
  for (const scope of scopes) {
    ctx.conversations.addInstructionDirectory(sessionId, scope);
    for (const name of NESTED_INSTRUCTION_FILES) {
      if (budget <= 0) break;
      const read = await ctx.tools().readInstruction(`${scope}/${name}`, budget, signal);
      if (read.status !== 'ok') continue;
      budget -= Buffer.byteLength(read.content);
      blocks.push(`--- ${nestedLabel(`${scope}/${name}`)}${read.truncated ? ' (truncated)' : ''} ---\n${read.content}`);
      if (name !== 'CLAUDE.md') break;
    }
  }
  return {blocks, budget};
}

async function collectMatchingRuleBlocks(params: {
  sessionId: string;
  relativePath: string;
  budget: number;
  ctx: NestedInstructionsContext;
  signal?: AbortSignal;
}): Promise<string[]> {
  const {sessionId, relativePath, ctx, signal} = params;
  let {budget} = params;
  if (budget <= 0) return [];

  let delivered = ctx.sessionDeliveredRules.get(sessionId);
  if (!delivered) {
    delivered = new Set<string>();
    ctx.sessionDeliveredRules.set(sessionId, delivered);
  }
  const blocks: string[] = [];
  const matchedRules = await ctx.loader().matchingRules(relativePath, delivered, signal);
  for (const rule of matchedRules) {
    if (budget <= 0) break;
    delivered.add(rule.path);
    budget -= Buffer.byteLength(rule.content);
    blocks.push(`--- ${ruleLabel(rule.path, rule.paths)}${rule.truncated ? ' (truncated)' : ''} ---\n${rule.content}`);
  }
  return blocks;
}

/**
 * AGENTS.md lồng nhau (ADR 0041) & rule theo đường dẫn `.cosmew/.claude/rules/*.md` (ADR 0124): sau khi
 * đọc thành công dưới chuỗi thư mục làm việc hoặc khớp glob `paths:` của một rule, các chỉ dẫn đó
 * được ghi nhớ cho session và hiển thị một lần kèm kết quả đọc dưới dạng dữ liệu dự án.
 */
export async function appendNestedInstructions(
  ctx: NestedInstructionsContext,
  result: ToolResult,
  signal?: AbortSignal,
): Promise<ToolResult> {
  const sessionId = ctx.activeSessionId();
  if (result.status !== 'ok' || !result.target || !sessionId) return result;
  try {
    const target = ctx.workspaceTree().resolve(result.target);
    const isFileTarget = target.kind === 'file' && Boolean(target.relative) && target.relative !== '.';
    if (isFileTarget) ctx.rememberRuleFile(sessionId, target.relative);

    const directory = target.kind === 'directory' ? target.relative : dirname(target.relative);
    const initialBudget = ctx.contextBudget.maxFileBytes ?? 16384;
    const scopeResult = await collectNestedScopeBlocks({directory, sessionId, budget: initialBudget, ctx, signal});
    const ruleBlocks = isFileTarget
      ? await collectMatchingRuleBlocks({
          sessionId,
          relativePath: target.relative,
          budget: scopeResult.budget,
          ctx,
          signal,
        })
      : [];
    const blocks = [...scopeResult.blocks, ...ruleBlocks];
    if (!blocks.length) return result;

    const note = NESTED_NOTE_HEADER + blocks.join('\n');
    const room = 60000 - Buffer.byteLength(result.content);
    if (room <= 200) return result;
    const fitted = fitUtf8Prefix(note, room);
    return fitted ? {...result, content: result.content + fitted} : result;
  } catch (error) {
    if (signal?.aborted) throw error;
    return result;
  }
}

function extractVisibleNestedText(conversations: SqliteConversations, sessionId: string): string {
  let recovered;
  try {
    recovered = conversations.recover(sessionId);
  } catch {
    return '';
  }
  if (!recovered) return '';
  const through = recovered.compaction?.throughRevision ?? 0;
  const start = Math.max(0, Math.min(through, recovered.messages.length));
  return recovered.messages
    .slice(start)
    .filter(message => message.role === 'tool' && message.content.includes(NESTED_NOTE_MARKER))
    .map(message => message.content)
    .join('\n');
}

async function needsNestedScopeReload(params: {
  scope: string;
  visibleNested: string;
  maxRead: number;
  tools: () => ToolDispatcher;
  signal?: AbortSignal;
}): Promise<boolean> {
  const {scope, visibleNested, maxRead, tools, signal} = params;
  let covered = true;
  let foundAny = false;
  for (const name of NESTED_INSTRUCTION_FILES) {
    const path = `${scope}/${name}`;
    const read = await tools().readInstruction(path, maxRead, signal);
    signal?.throwIfAborted();
    if (read.status === 'missing') continue;
    if (read.status !== 'ok' || !read.content.trim()) {
      if (read.status !== 'ok') covered = false;
      if (name !== 'CLAUDE.md') break;
      continue;
    }
    foundAny = true;
    const expected = `--- ${nestedLabel(path)}${read.truncated ? ' (truncated)' : ''} ---\n${read.content}`;
    if (extractAtImports(read.content).length > 0 || !visibleNested.includes(expected)) {
      covered = false;
      break;
    }
    if (name !== 'CLAUDE.md') break;
  }
  return foundAny && !covered;
}

async function filterPendingNestedScopes(params: {
  allScopes: string[];
  visibleNested: string;
  maxRead: number;
  tools: () => ToolDispatcher;
  signal?: AbortSignal;
}): Promise<string[]> {
  const pendingScopes: string[] = [];
  for (const scope of params.allScopes) {
    const reload = await needsNestedScopeReload({
      scope,
      visibleNested: params.visibleNested,
      maxRead: params.maxRead,
      tools: params.tools,
      signal: params.signal,
    });
    if (reload) pendingScopes.push(scope);
  }
  return pendingScopes;
}

async function areActiveRulesCovered(params: {
  allActiveFiles: string[];
  visibleNested: string;
  loader: () => ProjectContextLoader;
  signal?: AbortSignal;
}): Promise<boolean> {
  const seenRules = new Set<string>();
  for (const file of params.allActiveFiles) {
    const matched = await params.loader().matchingRules(file, seenRules, params.signal);
    params.signal?.throwIfAborted();
    for (const rule of matched) {
      seenRules.add(rule.path);
      const expected = `--- ${ruleLabel(rule.path, rule.paths)}${rule.truncated ? ' (truncated)' : ''} ---\n${rule.content}`;
      if (!params.visibleNested.includes(expected)) return false;
    }
  }
  return true;
}

export async function filterUncoveredContextInputs(params: {
  sessionId: string | undefined;
  allScopes: string[];
  allActiveFiles: string[];
  ctx: NestedInstructionsContext;
  signal?: AbortSignal;
}): Promise<{scopes: string[]; activeFiles: string[]}> {
  const {sessionId, allScopes, allActiveFiles, ctx, signal} = params;
  if (!sessionId || !readOptimizationFlags().stablePrefix || (!allScopes.length && !allActiveFiles.length)) {
    return {scopes: allScopes, activeFiles: allActiveFiles};
  }
  const visibleNested = extractVisibleNestedText(ctx.conversations, sessionId);
  if (!visibleNested) return {scopes: allScopes, activeFiles: allActiveFiles};

  const maxRead = Math.min(ctx.contextBudget.maxFileBytes ?? 16384, ctx.contextBudget.maxBytes ?? 32768);
  const scopes = allScopes.length
    ? await filterPendingNestedScopes({allScopes, visibleNested, maxRead, tools: ctx.tools, signal})
    : allScopes;
  const activeFiles =
    allActiveFiles.length && (await areActiveRulesCovered({allActiveFiles, visibleNested, loader: ctx.loader, signal}))
      ? []
      : allActiveFiles;
  return {scopes, activeFiles};
}

export function createInstructionLoader(deps: {
  workspaceTree: () => WorkspaceRoot;
  tools: () => ToolDispatcher;
  toolsEnabled: () => boolean;
  contextBudget: ProjectContextOptions & {maxBytes: number};
}): ProjectContextLoader {
  return new ProjectContextLoader(
    deps.workspaceTree(),
    {
      read: (path, budget, readSignal, kind) =>
        deps.toolsEnabled()
          ? deps.tools().readInstruction(path, budget, readSignal, kind)
          : Promise.resolve({status: 'denied', code: 'WORKSPACE_NOT_APPROVED'}),
    },
    deps.contextBudget,
  );
}

export async function loadFilteredProjectContext(params: {
  sessionId: string | undefined;
  allScopes: string[];
  allActiveFiles: string[];
  ctx: NestedInstructionsContext;
  signal?: AbortSignal;
}) {
  const {scopes, activeFiles} = await filterUncoveredContextInputs(params);
  return params.ctx.loader().load(params.signal, scopes, activeFiles);
}
