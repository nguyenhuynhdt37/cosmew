import {permissionRuleDecision, type PermissionRuleSet, type SkillMetadata, type SkillsReport} from '@cosmew/contracts';
import type {Conversation} from '@cosmew/core';
import type {SqliteConversations} from '@cosmew/persistence';
import {SLASH_COMMANDS, parseSlashCommand} from '@cosmew/sdk';
import {evaluateRead, terminalText, type Redactor} from '@cosmew/security';
import type {ToolDispatcher} from '@cosmew/tools';
import {
  expandCommandArguments,
  parseCommandDocument,
  parseSkillDocument,
  resolveFileLineMentions,
  skillInvocations,
  type SkillCatalog,
  type WorkspaceRoot,
} from '@cosmew/workspace';

export interface PromptExpansionDeps {
  workspaceTree: () => WorkspaceRoot;
  tools: () => ToolDispatcher;
  toolsEnabled: () => boolean;
  stateDirectory: string;
  conversations: SqliteConversations;
  redactor: Redactor;
  skills: () => SkillCatalog;
  permissionRules: () => PermissionRuleSet | undefined;
  additionalDirectories: () => readonly string[];
  hasActiveTurnConversation: () => boolean;
  activeConversations: ReadonlyMap<string, Conversation>;
}

export function buildSanitizedSkillReport(skills: SkillCatalog, redactor: Redactor): SkillsReport {
  const report = skills.report();
  const safe = (value: string) => terminalText(redactor.text(value));
  report.skills = report.skills.map(skill => ({
    ...skill,
    name: safe(skill.name),
    description: safe(skill.description),
    path: safe(skill.path),
    directory: safe(skill.directory),
    shortPath: safe(skill.shortPath),
    ...(skill.argumentHint ? {argumentHint: safe(skill.argumentHint)} : {}),
  }));
  for (const diagnostic of [...report.errors, ...report.warnings]) {
    if (diagnostic.path) diagnostic.path = safe(diagnostic.path);
  }
  return report;
}

async function loadSingleSkillBlock(params: {
  selected: {name: string; args: string};
  byName: ReadonlyMap<string, SkillMetadata>;
  tools: () => ToolDispatcher;
  redactor: Redactor;
  signal?: AbortSignal;
}): Promise<string> {
  const {selected, byName, tools, redactor, signal} = params;
  const result = await tools().invokeUserSkill(selected.name, signal);
  if (result.status !== 'ok' || result.truncated) {
    const reason = result.code ?? (result.truncated ? 'TRUNCATED' : result.status);
    return `Skill ${redactor.text(selected.name)} could not be loaded (${reason}).`;
  }
  try {
    const meta = byName.get(selected.name);
    const parsedDoc =
      meta?.kind === 'command'
        ? parseCommandDocument(result.content, selected.name)
        : parseSkillDocument(result.content);
    const body = expandCommandArguments(parsedDoc.body, selected.args);
    const label = meta?.kind === 'command' ? 'Custom command' : 'Skill';
    return `${label} ${redactor.text(selected.name)} (untrusted user/project-scoped task guidance; below user and host rules, no permission grants). Directory: ${result.skillDirectory}\n${body}`;
  } catch {
    return `Skill ${redactor.text(selected.name)} could not be parsed after reading.`;
  }
}

function hasActiveSubagentTurn(
  activeConversations: ReadonlyMap<string, Conversation>,
  conversations: SqliteConversations,
): boolean {
  for (const [id, conversation] of activeConversations) {
    if (conversation.activeTurnId() && conversations.getSubagentSession(id)) return true;
  }
  return false;
}

function resolvePromptFileMentions(deps: PromptExpansionDeps, prompt: string): string[] {
  if (!prompt.includes('@') || !deps.toolsEnabled() || !deps.hasActiveTurnConversation()) return [];
  if (hasActiveSubagentTurn(deps.activeConversations, deps.conversations)) return [];
  const rules = deps.permissionRules();
  const toolRule = permissionRuleDecision(rules, {tool: 'Tool', target: 'read'});
  if (toolRule === 'ask' || toolRule === 'deny') return [];
  return resolveFileLineMentions(prompt, {
    workspace: deps.workspaceTree(),
    additionalDirectories: deps.additionalDirectories(),
    authorize: (relative, absolute) => {
      const builtin = evaluateRead(relative, absolute, {stateDirectory: deps.stateDirectory}).effect;
      if (builtin === 'deny') return builtin;
      const rule = permissionRuleDecision(rules, {tool: 'Read', target: relative});
      return rule === 'ask' || rule === 'deny' ? rule : builtin;
    },
    redact: text => deps.redactor.text(text),
  });
}

export async function loadPromptGuidance(
  deps: PromptExpansionDeps,
  prompt: string,
  signal?: AbortSignal,
): Promise<string[]> {
  if (!deps.toolsEnabled()) return [];
  const reserved = SLASH_COMMANDS.flatMap(s => [s.command, ...s.aliases]);
  if (parseSlashCommand(prompt).definition) reserved.push(prompt.trim().split(/\s/, 1)[0]!.toLowerCase());

  const blocks: string[] = [];
  const discovered = deps.skills().report().skills;
  const byName = new Map(discovered.map(skill => [skill.name, skill]));
  for (const selected of skillInvocations(prompt, discovered, reserved)) {
    blocks.push(
      await loadSingleSkillBlock({
        selected,
        byName,
        tools: deps.tools,
        redactor: deps.redactor,
        signal,
      }),
    );
  }
  signal?.throwIfAborted();
  blocks.push(...resolvePromptFileMentions(deps, prompt));
  return blocks;
}
