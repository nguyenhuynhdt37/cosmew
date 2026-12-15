import {z} from 'zod';
import {HOOK_NO_MCP_EVENTS, HOOK_NO_MODEL_EVAL_EVENTS, HOOK_UNBLOCKABLE_EVENTS} from './events';
import {
  FORBIDDEN_HOOK_KEYS,
  HOOK_ENV_VAR_NAME,
  HOOK_MCP_SERVER_NAME,
  HOOK_MCP_TOOL_NAME,
  MAX_HOOK_ALLOWED_ENV_VARS,
  MAX_HOOK_CONTEXT_LIMIT_BYTES,
  MAX_HOOK_MODEL_CHARS,
  MAX_HOOK_PROMPT_CHARS,
  MAX_HOOK_STATUS_MESSAGE_CHARS,
  MIN_HOOK_CONTEXT_LIMIT_BYTES,
  hookDefinitionToConfigured,
  hookTimeoutBounds,
  isPlainRecord,
  sanitizeHookHeaders,
  sanitizeHookMcpInput,
  validateHookHttpUrl,
} from './sanitizers';
import type {
  HookAgentDefinition,
  HookCommandDefinition,
  HookFailurePolicy,
  HookHandlerType,
  HookHttpDefinition,
  HookMcpToolDefinition,
  HookPromptDefinition,
  ParseHookHandlerOptions,
  ParsedHookHandler,
} from './types';

/**
 * Normalizes a hook matcher entry from canonical `{matcher?, hooks: [...]}` or shorthand
 * single-handler objects `{matcher?, type?, command, ...}` (used by `dsh` and flat configs).
 */
export function normalizeHookMatcherEntry(raw: unknown): {matcher?: unknown; hooks: unknown[]} | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (Array.isArray(obj.hooks)) {
    return {...(obj.matcher !== undefined ? {matcher: obj.matcher} : {}), hooks: obj.hooks};
  }
  if (
    typeof obj.command === 'string' ||
    obj.type === 'command' ||
    obj.type === 'http' ||
    obj.type === 'mcp_tool' ||
    obj.type === 'prompt' ||
    obj.type === 'agent'
  ) {
    const handler: Record<string, unknown> = {...obj};
    delete handler.matcher;
    if (handler.type === undefined && typeof handler.command === 'string') {
      handler.type = 'command';
    }
    return {...(obj.matcher !== undefined ? {matcher: obj.matcher} : {}), hooks: [handler]};
  }
  return undefined;
}

const hookStatusMessageSchema = z
  .string({error: 'ignored hook with invalid statusMessage'})
  .max(MAX_HOOK_STATUS_MESSAGE_CHARS, {error: 'ignored hook with invalid statusMessage'})
  .refine(value => !/[\u0000-\u001f]/.test(value), {error: 'ignored hook with invalid statusMessage'})
  .transform(value => value.trim() || undefined);

const HOOK_CONTEXT_LIMIT_MSG = `ignored hook with invalid additionalContextLimit (${MIN_HOOK_CONTEXT_LIMIT_BYTES}..${MAX_HOOK_CONTEXT_LIMIT_BYTES})`;
const hookContextLimitSchema = z
  .number({error: HOOK_CONTEXT_LIMIT_MSG})
  .int({error: HOOK_CONTEXT_LIMIT_MSG})
  .min(MIN_HOOK_CONTEXT_LIMIT_BYTES, {error: HOOK_CONTEXT_LIMIT_MSG})
  .max(MAX_HOOK_CONTEXT_LIMIT_BYTES, {error: HOOK_CONTEXT_LIMIT_MSG});

const hookOnFailureSchema = z.enum(['continue', 'block'], {
  error: 'ignored hook with invalid onFailure (must be "continue" or "block")',
});

const MCP_IDENTIFIER_MSG = 'ignored mcp_tool hook with invalid server or tool identifier';
const mcpIdentifierSchema = (pattern: RegExp) =>
  z
    .string({error: MCP_IDENTIFIER_MSG})
    .regex(pattern, {error: MCP_IDENTIFIER_MSG})
    .refine(value => !FORBIDDEN_HOOK_KEYS.has(value), {error: MCP_IDENTIFIER_MSG});

const hookMcpServerSchema = mcpIdentifierSchema(HOOK_MCP_SERVER_NAME);
const hookMcpToolSchema = mcpIdentifierSchema(HOOK_MCP_TOOL_NAME);

const UNBLOCKABLE_ASYNC_MSG = 'ignored hook (onFailure: "block" requires a synchronous blocking-capable event)';

function pickSharedHookFields(v: {
  enabled?: boolean;
  timeout?: number;
  async?: boolean;
  statusMessage?: string;
  onFailure?: HookFailurePolicy;
  additionalContextLimit?: number;
}) {
  return {
    ...(v.enabled === false ? {enabled: false} : {}),
    ...(v.timeout !== undefined ? {timeout: v.timeout} : {}),
    ...(v.async ? {async: true} : {}),
    ...(v.statusMessage ? {statusMessage: v.statusMessage} : {}),
    ...(v.onFailure ? {onFailure: v.onFailure} : {}),
    ...(v.additionalContextLimit !== undefined ? {additionalContextLimit: v.additionalContextLimit} : {}),
  };
}

function createHookHandlerSchema(options: ParseHookHandlerOptions) {
  const {event, maxCommandChars, timeoutMode, transformString} = options;
  const trimTransform = (text: string) => {
    const trimmed = text.trim();
    return transformString ? transformString(trimmed) : trimmed;
  };
  const textField = (requiredMsg: string, invalidMsg: string, maxChars: number, postTrim = false) =>
    z
      .string({error: requiredMsg})
      .transform(v => {
        const next = trimTransform(v);
        return postTrim ? next.trim() : next;
      })
      .refine(v => v.length > 0 && v.length <= maxChars && !v.includes('\u0000'), {error: invalidMsg});

  const baseShapeFor = (type: HookHandlerType) => {
    const bounds = hookTimeoutBounds(event, type);
    const timeoutMsg = `ignored hook with invalid timeout (must be 1..${bounds.rejectMaxSec} seconds)`;
    return {
      enabled: z.boolean({error: 'ignored hook with non-boolean enabled'}).optional(),
      async: z
        .boolean({error: 'ignored hook with non-boolean async'})
        .refine(v => type === 'command' || type === 'http' || !v, {error: `ignored ${type} hook with async: true`})
        .optional(),
      onFailure: hookOnFailureSchema
        .refine(v => v !== 'block' || !HOOK_UNBLOCKABLE_EVENTS.has(event), {error: UNBLOCKABLE_ASYNC_MSG})
        .optional(),
      statusMessage: hookStatusMessageSchema.optional(),
      additionalContextLimit: hookContextLimitSchema.optional(),
      timeout: z
        .number({error: timeoutMsg})
        .refine(Number.isFinite, {error: timeoutMsg})
        .refine(v => timeoutMode !== 'reject' || (v >= 1 && v <= bounds.rejectMaxSec), {error: timeoutMsg})
        .transform(v => Math.min(bounds.maxSec, Math.max(1, v)))
        .optional(),
    };
  };

  const commandSchema = z
    .object({
      type: z.literal('command'),
      ...baseShapeFor('command'),
      command: textField(
        'ignored command hook without command string',
        'ignored hook with empty or invalid command',
        maxCommandChars,
      ),
      commandWindows: textField(
        'ignored hook with invalid commandWindows',
        'ignored hook with empty or invalid commandWindows',
        maxCommandChars,
      ).optional(),
    })
    .transform((v): HookCommandDefinition => ({
      type: 'command',
      command: v.command,
      ...(v.commandWindows ? {commandWindows: v.commandWindows} : {}),
      ...pickSharedHookFields(v),
    }));

  const httpSchema = z
    .object({
      type: z.literal('http'),
      ...baseShapeFor('http'),
      url: z.string({error: 'ignored http hook without url string'}).transform((rawUrl, ctx) => {
        const check = validateHookHttpUrl(trimTransform(rawUrl).trim());
        if (!check.ok) {
          ctx.addIssue({code: 'custom', message: `ignored http hook (${check.reason})`});
          return z.NEVER;
        }
        return check.url.href;
      }),
      headers: z
        .custom<Record<string, unknown>>(isPlainRecord, {error: 'ignored http hook with non-object headers'})
        .transform((rawHeaders, ctx) => {
          const res = sanitizeHookHeaders(rawHeaders, transformString);
          if (!res.ok) {
            ctx.addIssue({code: 'custom', message: res.message});
            return z.NEVER;
          }
          return res.headers;
        })
        .optional(),
      allowedEnvVars: z
        .array(z.unknown(), {error: 'ignored http hook with invalid allowedEnvVars'})
        .max(MAX_HOOK_ALLOWED_ENV_VARS, {error: 'ignored http hook with invalid allowedEnvVars'})
        .pipe(
          z.array(
            z
              .string({error: 'ignored http hook with invalid allowedEnvVars entry'})
              .regex(HOOK_ENV_VAR_NAME, {error: 'ignored http hook with invalid allowedEnvVars entry'}),
          ),
        )
        .transform(items => {
          const vars = [...new Set(items)];
          return vars.length > 0 ? vars : undefined;
        })
        .optional(),
    })
    .transform((v): HookHttpDefinition => ({
      type: 'http',
      url: v.url,
      ...(v.headers ? {headers: v.headers} : {}),
      ...(v.allowedEnvVars ? {allowedEnvVars: v.allowedEnvVars} : {}),
      ...pickSharedHookFields(v),
    }));

  const buildModelEvalSchema = <T extends 'prompt' | 'agent'>(type: T) => {
    const payloadSchema = z.object({
      prompt: textField(
        `ignored ${type} hook without prompt string`,
        `ignored ${type} hook with empty or invalid prompt`,
        MAX_HOOK_PROMPT_CHARS,
        true,
      ),
      model: z
        .string({error: `ignored ${type} hook with invalid model`})
        .max(MAX_HOOK_MODEL_CHARS, {error: `ignored ${type} hook with invalid model`})
        .refine(v => !/[\u0000-\u001f\u007f]/.test(v), {error: `ignored ${type} hook with invalid model`})
        .transform(v => v.trim())
        .refine(v => v.length > 0, {error: `ignored ${type} hook with empty model`})
        .optional(),
    });
    return z
      .object({
        type: z.literal(type),
        ...baseShapeFor(type),
        prompt: z.unknown().optional(),
        model: z.unknown().optional(),
      })
      .transform((v, ctx): HookPromptDefinition | HookAgentDefinition => {
        if (HOOK_NO_MODEL_EVAL_EVENTS.has(event)) {
          ctx.addIssue({code: 'custom', message: `ignored ${type} hook on ${event}`});
          return z.NEVER;
        }
        const parsed = payloadSchema.safeParse({prompt: v.prompt, model: v.model});
        if (!parsed.success) {
          ctx.addIssue({code: 'custom', message: parsed.error.issues[0]!.message});
          return z.NEVER;
        }
        return {
          type,
          prompt: parsed.data.prompt,
          ...(parsed.data.model ? {model: parsed.data.model} : {}),
          ...pickSharedHookFields(v),
        };
      });
  };

  const mcpPayloadSchema = z.object({
    server: hookMcpServerSchema,
    tool: hookMcpToolSchema,
    input: z
      .custom<Record<string, unknown>>(isPlainRecord, {error: 'ignored mcp_tool hook with non-object input'})
      .transform((val, ctx) => {
        const res = sanitizeHookMcpInput(val, transformString);
        if (!res.ok) {
          ctx.addIssue({code: 'custom', message: res.message});
          return z.NEVER;
        }
        return res.input;
      })
      .optional(),
  });

  const mcpSchema = z
    .object({
      type: z.literal('mcp_tool'),
      ...baseShapeFor('mcp_tool'),
      server: z.unknown().optional(),
      tool: z.unknown().optional(),
      input: z.unknown().optional(),
    })
    .transform((v, ctx): HookMcpToolDefinition => {
      if (HOOK_NO_MCP_EVENTS.has(event)) {
        ctx.addIssue({code: 'custom', message: `ignored mcp_tool hook on ${event}`});
        return z.NEVER;
      }
      const parsed = mcpPayloadSchema.safeParse({server: v.server, tool: v.tool, input: v.input});
      if (!parsed.success) {
        ctx.addIssue({code: 'custom', message: parsed.error.issues[0]!.message});
        return z.NEVER;
      }
      return {
        type: 'mcp_tool',
        server: parsed.data.server,
        tool: parsed.data.tool,
        ...(parsed.data.input ? {input: parsed.data.input} : {}),
        ...pickSharedHookFields(v),
      };
    });

  return z
    .discriminatedUnion(
      'type',
      [commandSchema, mcpSchema, httpSchema, buildModelEvalSchema('prompt'), buildModelEvalSchema('agent')],
      {error: () => 'ignored hook (expected type "command", "mcp_tool", "http", "prompt", or "agent")'},
    )
    .superRefine((val, ctx) => {
      if ('async' in val && val.onFailure === 'block' && val.async) {
        ctx.addIssue({code: 'custom', message: UNBLOCKABLE_ASYNC_MSG});
      }
    });
}

/** Validates and normalizes one hook handler (`command`, `mcp_tool`, `http`, `prompt`, or `agent`) for settings and plugins. */
export function parseHookHandlerDefinition(
  raw: unknown,
  options: ParseHookHandlerOptions,
  diagnostics: string[],
): ParsedHookHandler | undefined {
  const {event, labelPrefix} = options;
  if (!isPlainRecord(raw)) {
    diagnostics.push(`${labelPrefix}: ignored non-object hook definition`);
    return undefined;
  }
  const normalizedRaw: Record<string, unknown> = {...raw};
  if (normalizedRaw.type === undefined && typeof normalizedRaw.command === 'string') {
    normalizedRaw.type = 'command';
  }
  if (normalizedRaw.commandWindows === undefined && normalizedRaw.command_windows !== undefined) {
    normalizedRaw.commandWindows = normalizedRaw.command_windows;
  }
  const result = createHookHandlerSchema(options).safeParse(normalizedRaw);
  if (!result.success) {
    diagnostics.push(`${labelPrefix}: ${result.error.issues[0]!.message}`);
    return undefined;
  }
  const definition = result.data;
  return {
    definition,
    configured: hookDefinitionToConfigured(
      options.scope,
      event,
      options.matcher,
      definition,
      options.pluginId,
      options.pluginRoot,
    ),
  };
}
