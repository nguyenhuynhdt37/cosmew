import {attributeUsage, permissionRuleDecision, type Message, type Selection} from '@cosmew/contracts';
import {extractAutoMemories} from '@cosmew/core';
import {redactModel, terminalText} from '@cosmew/security';
import type {EphemeralTasksDeps} from './model-routing';

export function canWriteAutoMemory(deps: EphemeralTasksDeps, signal?: AbortSignal): boolean {
  if (signal?.aborted) return false;
  if (!deps.toolsEnabled() || !deps.memoriesAutoExtract) return false;
  if (['plan', 'review'].includes(deps.getMode())) return false;
  if (deps.getPermissionMode() === 'plan') return false;
  const rules = deps.getPermissionRules?.();
  if (rules && permissionRuleDecision(rules, {tool: 'Tool', target: 'memory'}) === 'deny') {
    return false;
  }
  return true;
}

export async function runAfterTurnAutoMemory(
  deps: EphemeralTasksDeps,
  input: {sessionId: string; selection: Selection; messages: readonly Message[]},
  signal?: AbortSignal,
): Promise<string[]> {
  if (!canWriteAutoMemory(deps, signal)) return [];
  const account = deps.accounts.get(input.selection.accountId);
  if (account.status === 'logged-out') return [];
  const info = deps.cachedModel(account, input.selection.modelId);
  if (!info) return [];

  const extractionModel = redactModel(deps.modelPort(account, input.selection, info), deps.redactor);
  const extracted = await extractAutoMemories({
    model: extractionModel,
    selection: input.selection,
    messages: input.messages,
    existing: deps.memories().list(),
    redact: text => terminalText(deps.redactor.text(text)),
    signal,
    onUsage: usage => {
      try {
        deps.conversations.addUsage?.(input.sessionId, attributeUsage(usage, {sessionId: input.sessionId}));
      } catch {
        /* standalone usage billing is best-effort */
      }
    },
  });
  // TOCTOU revalidation: mode, permissionMode, abort state, or Tool(memory) deny rules may have changed while awaiting extraction.
  if (!canWriteAutoMemory(deps, signal)) return [];

  const saved: string[] = [];
  for (const candidate of extracted.candidates) {
    if (!canWriteAutoMemory(deps, signal)) break;
    try {
      deps.memories().write(candidate);
      saved.push(candidate.name);
    } catch {
      /* skip entries rejected by memory store limits or concurrent writes */
    }
  }
  return saved;
}
