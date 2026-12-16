import {
  CosmewError,
  type ProjectContextOptions,
  type ProjectContextPort,
  type ProjectContextReport,
  type SkillsPort,
  type ToolResult,
} from '@cosmew/contracts';
import {renderSkillCatalog, type ProjectContextLoader} from '@cosmew/workspace';
import {
  appendNestedInstructions,
  createInstructionLoader,
  loadFilteredProjectContext,
  type NestedInstructionsContext,
} from './nested-rules';
import {buildSanitizedSkillReport, loadPromptGuidance, type PromptExpansionDeps} from './prompt-expansion';

export interface ProjectInstructionsDeps extends PromptExpansionDeps {
  contextBudget: ProjectContextOptions & {maxBytes: number};
  activeSessionId: () => string | undefined;
}

export function projectContextOptions(options: ProjectContextOptions): ProjectContextOptions & {maxBytes: number} {
  const envBudget = process.env.COSMEW_PROJECT_CONTEXT_MAX_BYTES;
  if (options.maxBytes === undefined && envBudget !== undefined && !/^\d+$/.test(envBudget)) {
    throw new CosmewError('INVALID_INPUT');
  }
  const resolved = {...options, maxBytes: options.maxBytes ?? (envBudget === undefined ? 32768 : Number(envBudget))};
  const valid = [resolved.maxBytes, resolved.maxFileBytes ?? 16384].every(
    n => Number.isSafeInteger(n) && n >= 0 && n <= 65536,
  );
  if (!valid) throw new CosmewError('INVALID_INPUT');
  return resolved;
}

export function createProjectInstructionsRuntime(deps: ProjectInstructionsDeps) {
  let contextLoader: ProjectContextLoader | undefined;
  let projectReport: ProjectContextReport | null = null;
  const sessionActiveRuleFiles = new Map<string, Set<string>>();
  const sessionDeliveredRules = new Map<string, Set<string>>();

  const loader = () => (contextLoader ??= createInstructionLoader(deps));
  const sessionInstructionDirectories = (): string[] => {
    const id = deps.activeSessionId();
    return id ? deps.conversations.listInstructionDirectories(id) : [];
  };
  const rememberRuleFile = (sessionId: string, relativePath: string): void => {
    const set = sessionActiveRuleFiles.get(sessionId) ?? new Set<string>();
    sessionActiveRuleFiles.set(sessionId, set);
    if (set.size < 256) set.add(relativePath);
  };
  const clearSessionState = (sessionId: string): void => {
    sessionActiveRuleFiles.delete(sessionId);
    sessionDeliveredRules.delete(sessionId);
  };

  const nestedCtx: NestedInstructionsContext = {
    workspaceTree: deps.workspaceTree,
    tools: deps.tools,
    contextBudget: deps.contextBudget,
    conversations: deps.conversations,
    activeSessionId: deps.activeSessionId,
    loader,
    sessionInstructionDirectories,
    rememberRuleFile,
    sessionDeliveredRules,
  };

  const projectContext: ProjectContextPort = {
    load: async signal => {
      if (!deps.toolsEnabled()) return null;
      const sessionId = deps.activeSessionId();
      const allActiveFiles = sessionId ? [...(sessionActiveRuleFiles.get(sessionId) ?? [])] : [];
      const snapshot = await loadFilteredProjectContext({
        sessionId,
        allScopes: sessionInstructionDirectories(),
        allActiveFiles,
        ctx: nestedCtx,
        signal,
      });
      if (!deps.toolsEnabled()) return null;
      const {content: _content, ...report} = snapshot;
      projectReport = report;
      return snapshot;
    },
  };

  const skillReport = () => buildSanitizedSkillReport(deps.skills(), deps.redactor);
  // Core truyền danh mục này dưới dạng ngữ cảnh người dùng/dự án không tin cậy, không bao giờ xem là chỉ dẫn cấp host.
  const skillPort: SkillsPort = {
    instructions: () => (deps.toolsEnabled() ? renderSkillCatalog(skillReport().skills).instructions : ''),
    loadPrompt: (prompt, signal) => loadPromptGuidance(deps, prompt, signal),
  };

  return {
    rememberRuleFile,
    clearSessionState,
    withNestedInstructions: (result: ToolResult, signal?: AbortSignal) =>
      appendNestedInstructions(nestedCtx, result, signal),
    projectContext,
    skillReport,
    skillPort,
    getProjectContextReport: () => (deps.toolsEnabled() && projectReport ? structuredClone(projectReport) : null),
    getProjectReportBytes: () => (deps.toolsEnabled() ? (projectReport?.usedBytes ?? 0) : 0),
  };
}
