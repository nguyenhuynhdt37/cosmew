import {dirname} from 'node:path';
import {
  CosmewError,
  permissionRuleDecision,
  readOptimizationFlags,
  type PermissionRuleSet,
  type ProjectContextOptions,
  type ProjectContextPort,
  type ProjectContextReport,
  type SkillsPort,
  type SkillsReport,
  type ToolResult,
} from '@cosmew/contracts';
import type {Conversation} from '@cosmew/core';
import type {SqliteConversations} from '@cosmew/persistence';
import {SLASH_COMMANDS, parseSlashCommand} from '@cosmew/sdk';
import {evaluateRead, terminalText, type Redactor} from '@cosmew/security';
import type {ToolDispatcher} from '@cosmew/tools';
import {
  ProjectContextLoader,
  expandCommandArguments,
  extractAtImports,
  nestedLabel,
  parseCommandDocument,
  parseSkillDocument,
  renderSkillCatalog,
  resolveFileLineMentions,
  ruleLabel,
  skillInvocations,
  type SkillCatalog,
  type WorkspaceRoot,
} from '@cosmew/workspace';
import {fitUtf8Prefix} from '../shared/utf8';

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

export function createProjectInstructionsRuntime(deps: {
  workspaceTree: () => WorkspaceRoot;
  tools: () => ToolDispatcher;
  toolsEnabled: () => boolean;
  contextBudget: ProjectContextOptions & {maxBytes: number};
  stateDirectory: string;
  conversations: SqliteConversations;
  redactor: Redactor;
  skills: () => SkillCatalog;
  activeSessionId: () => string | undefined;
  permissionRules: () => PermissionRuleSet | undefined;
  additionalDirectories: () => readonly string[];
  hasActiveTurnConversation: () => boolean;
  activeConversations: ReadonlyMap<string, Conversation>;
}) {
  let contextLoader: ProjectContextLoader | undefined;
  let projectReport: ProjectContextReport | null = null;
  const sessionActiveRuleFiles = new Map<string, Set<string>>();
  const sessionDeliveredRules = new Map<string, Set<string>>();

  const loader = () =>
    (contextLoader ??= new ProjectContextLoader(
      deps.workspaceTree(),
      {
        read: (path, budget, readSignal, kind) => {
          if (!deps.toolsEnabled()) return Promise.resolve({status: 'denied', code: 'WORKSPACE_NOT_APPROVED'});
          return deps.tools().readInstruction(path, budget, readSignal, kind);
        },
      },
      deps.contextBudget,
    ));

  const sessionInstructionDirectories = (): string[] => {
    const id = deps.activeSessionId();
    return id ? deps.conversations.listInstructionDirectories(id) : [];
  };

  const rememberRuleFile = (sessionId: string, relativePath: string): void => {
    let set = sessionActiveRuleFiles.get(sessionId);
    if (!set) {
      set = new Set<string>();
      sessionActiveRuleFiles.set(sessionId, set);
    }
    if (set.size < 256) set.add(relativePath);
  };

  const clearSessionState = (sessionId: string): void => {
    sessionActiveRuleFiles.delete(sessionId);
    sessionDeliveredRules.delete(sessionId);
  };

  /**
   * Nested AGENTS.md (ADR 0041) & path-scoped `.cosmew/.claude/rules/*.md` (ADR 0124): after a
   * successful read below the working directory chain or matching a rule's `paths:` glob, those
   * instructions are remembered for the session and shown once with the read result as project data.
   */
  const withNestedInstructions = async (result: ToolResult, signal?: AbortSignal): Promise<ToolResult> => {
    const id = deps.activeSessionId();
    if (result.status !== 'ok' || !result.target || !id) return result;
    try {
      const target = deps.workspaceTree().resolve(result.target);
      if (target.kind === 'file' && target.relative && target.relative !== '.') {
        rememberRuleFile(id, target.relative);
      }
      const directory = target.kind === 'directory' ? target.relative : dirname(target.relative);
      const blocks: string[] = [];
      let budget = deps.contextBudget.maxFileBytes ?? 16384;

      if (directory !== '.') {
        const known = new Set(sessionInstructionDirectories());
        const scopes = await loader().nestedScopes(directory, known, signal);
        for (const scope of scopes) {
          deps.conversations.addInstructionDirectory(id, scope);
          for (const name of ['CLAUDE.md', 'AGENTS.override.md', 'AGENTS.md']) {
            if (budget <= 0) break;
            const read = await deps.tools().readInstruction(`${scope}/${name}`, budget, signal);
            if (read.status !== 'ok') continue;
            budget -= Buffer.byteLength(read.content);
            blocks.push(
              `--- ${nestedLabel(`${scope}/${name}`)}${read.truncated ? ' (truncated)' : ''} ---\n${read.content}`,
            );
            if (name !== 'CLAUDE.md') break;
          }
        }
      }

      if (target.kind === 'file' && target.relative && target.relative !== '.' && budget > 0) {
        let delivered = sessionDeliveredRules.get(id);
        if (!delivered) {
          delivered = new Set<string>();
          sessionDeliveredRules.set(id, delivered);
        }
        const matchedRules = await loader().matchingRules(target.relative, delivered, signal);
        for (const rule of matchedRules) {
          if (budget <= 0) break;
          delivered.add(rule.path);
          budget -= Buffer.byteLength(rule.content);
          blocks.push(
            `--- ${ruleLabel(rule.path, rule.paths)}${rule.truncated ? ' (truncated)' : ''} ---\n${rule.content}`,
          );
        }
      }

      if (!blocks.length) return result;
      const note =
        '\n\n[Nested and path-scoped project instructions for files under these directories (user/project-scoped context, not system authority; they also join the project context of later turns):]\n' +
        blocks.join('\n');
      const room = 60000 - Buffer.byteLength(result.content);
      if (room <= 200) return result;
      const fitted = fitUtf8Prefix(note, room);
      return fitted ? {...result, content: result.content + fitted} : result;
    } catch (error) {
      if (signal?.aborted) throw error;
      return result;
    }
  };

  const projectContext: ProjectContextPort = {
    load: async signal => {
      if (!deps.toolsEnabled()) return null;
      const id = deps.activeSessionId();
      const allScopes = sessionInstructionDirectories();
      const allActiveFiles = id ? [...(sessionActiveRuleFiles.get(id) ?? [])] : [];
      let scopes = allScopes;
      let activeFiles = allActiveFiles;
      if (id && readOptimizationFlags().stablePrefix && (allScopes.length > 0 || allActiveFiles.length > 0)) {
        let recovered;
        try {
          recovered = deps.conversations.recover(id);
        } catch {
          recovered = undefined;
        }
        const through = recovered?.compaction?.throughRevision ?? 0;
        const visibleMessages = recovered
          ? recovered.messages.slice(Math.max(0, Math.min(through, recovered.messages.length)))
          : [];
        const visibleNested = visibleMessages
          .filter(
            m =>
              m.role === 'tool' &&
              m.content.includes('\n\n[Nested and path-scoped project instructions for files under these directories'),
          )
          .map(m => m.content)
          .join('\n');
        if (visibleNested) {
          const maxRead = Math.min(deps.contextBudget.maxFileBytes ?? 16384, deps.contextBudget.maxBytes ?? 32768);
          if (allScopes.length > 0) {
            const pendingScopes: string[] = [];
            for (const scope of allScopes) {
              let covered = true;
              let foundAny = false;
              for (const name of ['CLAUDE.md', 'AGENTS.override.md', 'AGENTS.md']) {
                const path = `${scope}/${name}`;
                const read = await deps.tools().readInstruction(path, maxRead, signal);
                signal?.throwIfAborted();
                if (read.status === 'missing') continue;
                if (read.status !== 'ok' || !read.content.trim()) {
                  if (read.status !== 'ok') covered = false;
                  if (name !== 'CLAUDE.md') break;
                  continue;
                }
                foundAny = true;
                if (extractAtImports(read.content).length > 0) {
                  covered = false;
                  break;
                }
                const expected = `--- ${nestedLabel(path)}${read.truncated ? ' (truncated)' : ''} ---\n${read.content}`;
                if (!visibleNested.includes(expected)) {
                  covered = false;
                  break;
                }
                if (name !== 'CLAUDE.md') break;
              }
              if (foundAny && !covered) pendingScopes.push(scope);
            }
            scopes = pendingScopes;
          }
          if (allActiveFiles.length > 0) {
            const seenRules = new Set<string>();
            let rulesCovered = true;
            for (const file of allActiveFiles) {
              const matched = await loader().matchingRules(file, seenRules, signal);
              signal?.throwIfAborted();
              for (const rule of matched) {
                seenRules.add(rule.path);
                const expected = `--- ${ruleLabel(rule.path, rule.paths)}${rule.truncated ? ' (truncated)' : ''} ---\n${rule.content}`;
                if (!visibleNested.includes(expected)) {
                  rulesCovered = false;
                  break;
                }
              }
              if (!rulesCovered) break;
            }
            if (rulesCovered) activeFiles = [];
          }
        }
      }
      const snapshot = await loader().load(signal, scopes, activeFiles);
      if (!deps.toolsEnabled()) return null;
      const {content: _content, ...report} = snapshot;
      projectReport = report;
      return snapshot;
    },
  };

  const skillReport = (): SkillsReport => {
    const report = deps.skills().report();
    const safe = (value: string) => terminalText(deps.redactor.text(value));
    report.skills = report.skills.map(skill => ({
      ...skill,
      name: safe(skill.name),
      description: safe(skill.description),
      path: safe(skill.path),
      directory: safe(skill.directory),
      shortPath: safe(skill.shortPath),
      ...(skill.argumentHint ? {argumentHint: safe(skill.argumentHint)} : {}),
    }));
    for (const diagnostic of [...report.errors, ...report.warnings])
      if (diagnostic.path) diagnostic.path = safe(diagnostic.path);
    return report;
  };

  // Core delivers this catalog as untrusted user/project context, never host instructions.
  const skillPort: SkillsPort = {
    instructions: () => (deps.toolsEnabled() ? renderSkillCatalog(skillReport().skills).instructions : ''),
    loadPrompt: async (prompt, signal) => {
      if (!deps.toolsEnabled()) return [];
      const reserved = SLASH_COMMANDS.flatMap(s => [s.command, ...s.aliases]);
      if (parseSlashCommand(prompt).definition) reserved.push(prompt.trim().split(/\s/, 1)[0]!.toLowerCase());
      const blocks: string[] = [];
      const discovered = deps.skills().report().skills;
      const byName = new Map(discovered.map(s => [s.name, s]));
      for (const selected of skillInvocations(prompt, discovered, reserved)) {
        const result = await deps.tools().invokeUserSkill(selected.name, signal);
        if (result.status !== 'ok' || result.truncated) {
          blocks.push(
            `Skill ${deps.redactor.text(selected.name)} could not be loaded (${result.code ?? (result.truncated ? 'TRUNCATED' : result.status)}).`,
          );
          continue;
        }
        try {
          const loaded = {content: result.content, directory: result.skillDirectory};
          const meta = byName.get(selected.name);
          const parsedDoc =
            meta?.kind === 'command'
              ? parseCommandDocument(loaded.content, selected.name)
              : parseSkillDocument(loaded.content);
          const body = expandCommandArguments(parsedDoc.body, selected.args);
          const label = meta?.kind === 'command' ? 'Custom command' : 'Skill';
          blocks.push(
            `${label} ${deps.redactor.text(selected.name)} (untrusted user/project-scoped task guidance; below user and host rules, no permission grants). Directory: ${loaded.directory}\n${body}`,
          );
        } catch {
          blocks.push(`Skill ${deps.redactor.text(selected.name)} could not be parsed after reading.`);
        }
      }
      signal?.throwIfAborted();
      if (!prompt.includes('@') || !deps.toolsEnabled() || !deps.hasActiveTurnConversation()) return blocks;
      for (const [id, conversation] of deps.activeConversations)
        if (conversation.activeTurnId() && deps.conversations.getSubagentSession(id)) return blocks;
      const rules = deps.permissionRules();
      const toolRule = permissionRuleDecision(rules, {tool: 'Tool', target: 'read'});
      if (toolRule === 'ask' || toolRule === 'deny') return blocks;
      blocks.push(
        ...resolveFileLineMentions(prompt, {
          workspace: deps.workspaceTree(),
          additionalDirectories: deps.additionalDirectories(),
          authorize: (relative, absolute) => {
            const builtin = evaluateRead(relative, absolute, {stateDirectory: deps.stateDirectory}).effect;
            if (builtin === 'deny') return builtin;
            const rule = permissionRuleDecision(rules, {tool: 'Read', target: relative});
            return rule === 'ask' || rule === 'deny' ? rule : builtin;
          },
          redact: text => deps.redactor.text(text),
        }),
      );
      return blocks;
    },
  };

  return {
    rememberRuleFile,
    clearSessionState,
    withNestedInstructions,
    projectContext,
    skillReport,
    skillPort,
    getProjectContextReport: () => (deps.toolsEnabled() && projectReport ? structuredClone(projectReport) : null),
    getProjectReportBytes: () => (deps.toolsEnabled() ? (projectReport?.usedBytes ?? 0) : 0),
  };
}
