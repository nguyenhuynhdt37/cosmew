import {z} from 'zod';
import {SKILL_VISIBILITIES} from '../agent/skills';
import {selectionSchema} from '../core/primitives';
import {turnBudgetSchema} from '../telemetry/context-budget';
import {appearanceSchema, partialAppearanceSchema} from '../tui/appearance';
import {accountSchema, cacheSchema, providerSchema} from './provider';

/**
 * Rules saved by the previous permission model (ADR 0028/0055) may still use forms that no longer
 * exist (`Network(...)`, `Unsandboxed(...)`), so the stored shape stays lenient; the settings
 * migration (ADR 0061) converts them into the local settings file and removes the entry.
 */
const legacyRuleList = z.array(z.string().max(520)).max(200);
const legacyPermissionRuleSetSchema = z.strictObject({
  allow: legacyRuleList,
  ask: legacyRuleList,
  deny: legacyRuleList,
});

export const settingsSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    /** Stable local ChatGPT OAuth host identity, without credentials (ADR 0050). */
    chatgptHostID: z.string().uuid().optional(),
    providers: z.array(providerSchema).max(100),
    accounts: z.array(accountSchema).max(200),
    activeAccountId: z.string().uuid().nullable(),
    selection: selectionSchema.nullable(),
    projects: z.record(z.string(), selectionSchema),
    catalogs: z.array(cacheSchema).max(200),
    reasoningPreferences: z.record(z.string(), z.string().min(1).max(40)).optional(),
    sessionModes: z.record(z.string().uuid(), z.enum(['chat', 'plan', 'review'])).optional(),
    agentPreferences: z.strictObject({turnBudget: turnBudgetSchema.optional()}).optional(),
    appearance: appearanceSchema.optional(),
    projectSkillOverrides: z
      .record(z.string(), z.record(z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/), z.enum(SKILL_VISIBILITIES)))
      .optional(),
    projectAppearances: z.record(z.string(), partialAppearanceSchema).optional(),
    /** Project permission rules by workspace path (ADR 0028); optional, so older files still load. */
    projectPermissionRules: z.record(z.string(), legacyPermissionRuleSetSchema).optional(),
    /**
     * Content hashes of repository settings files the user approved (ADR 0061), by absolute path. A
     * changed file hashes differently and is untrusted again.
     */
    trustedProjectSettings: z.record(z.string(), z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(50)).optional(),
    /** Canonical workspaces explicitly trusted for interactive folder access (Claude-style persistent consent). */
    trustedWorkspaces: z.array(z.string().min(1).max(4096)).max(1000).optional(),
    /** Most recently selected account+model pairs, newest first (ADR 0135, contract 1.76). */
    recentModels: z.array(selectionSchema).max(20).optional(),
    /** Optional user-pinned account+model pair for built-in image generation (ADR 0200, contract 1.116). */
    imageSelection: selectionSchema.nullable().optional(),
  })
  .superRefine((settings, ctx) => {
    const unique = (values: string[]) => new Set(values).size === values.length;
    const validAccount = (id: string) => settings.accounts.some(a => a.id === id && a.status !== 'logged-out');
    if (
      !unique(settings.providers.map(p => p.id)) ||
      !unique(settings.accounts.map(a => a.id)) ||
      !unique(settings.accounts.map(a => a.alias)) ||
      !unique(settings.catalogs.map(c => `${c.accountId}\u0000${c.providerFingerprint}`))
    )
      ctx.addIssue({code: 'custom', message: 'Duplicate identity'});
    const keys = settings.accounts.flatMap(a => (a.credential.kind === 'keyring' ? [a.credential.key] : []));
    if (
      !unique(keys) ||
      settings.accounts.some(a => !settings.providers.some(p => p.id === a.providerId)) ||
      settings.catalogs.some(c => !settings.accounts.some(a => a.id === c.accountId))
    )
      ctx.addIssue({code: 'custom', message: 'Invalid identity reference'});
    if (
      (settings.activeAccountId && !validAccount(settings.activeAccountId)) ||
      (settings.selection && !validAccount(settings.selection.accountId)) ||
      (settings.imageSelection && !validAccount(settings.imageSelection.accountId)) ||
      Object.values(settings.projects).some(p => !validAccount(p.accountId))
    )
      ctx.addIssue({code: 'custom', message: 'Invalid selection'});
  });
export type Settings = z.infer<typeof settingsSchema>;
export const emptySettings = (): Settings => ({
  schemaVersion: 1,
  providers: [],
  accounts: [],
  activeAccountId: null,
  selection: null,
  projects: {},
  catalogs: [],
});
export interface SettingsStore {
  read(): Settings;
  update(change: (settings: Settings) => void): void;
}

/**
 * Who runs the coding agent (ADR 0029, 0049). Cosmew always owns the loop and every project tool;
 * a provider only answers API requests. `chat-only`: no folder consent, so no project tools.
 */
export type ExecutionBackendKind = 'hannes' | 'chat-only';
export interface ExecutionBackend {
  kind: ExecutionBackendKind;
  loopOwner: 'hannes';
  toolOwner: 'hannes' | 'none';
  label: string;
}
export function executionBackendFor(options: {toolsEnabled: boolean}): ExecutionBackend {
  return options.toolsEnabled
    ? {kind: 'hannes', loopOwner: 'hannes', toolOwner: 'hannes', label: 'Cosmew agent · Cosmew tools'}
    : {
        kind: 'chat-only',
        loopOwner: 'hannes',
        toolOwner: 'none',
        label: 'Cosmew agent · tools off (no folder consent)',
      };
}
