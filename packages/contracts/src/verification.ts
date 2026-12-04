import {z} from 'zod';
import type {Selection} from './models';
import type {TurnBudget, usageSchema} from './telemetry';

export const verificationModeSchema = z.enum(['off', 'light', 'strict', 'adaptive']);
export type VerificationMode = z.infer<typeof verificationModeSchema>;
const enabledModeSchema = verificationModeSchema.exclude(['off']);
const count = z.number().int().nonnegative();
export const verificationQaModeSchema = z.enum(['off', 'readonly', 'interactive']);
export type VerificationQaMode = z.infer<typeof verificationQaModeSchema>;
export const verificationQaModelSchema = z.strictObject({
  accountId: z.string().min(1).max(128).optional(),
  modelId: z.string().min(1).max(200),
});
export type VerificationQaModel = z.infer<typeof verificationQaModelSchema>;
export const verificationBrowserEngineSchema = z.enum([
  'auto',
  'chromium',
  'chrome',
  'chrome-beta',
  'chrome-canary',
  'firefox',
  'webkit',
  'msedge',
  'brave',
  'arc',
]);
export const VERIFICATION_BROWSER_ENGINES = verificationBrowserEngineSchema.options;
export type VerificationBrowserEngine = z.infer<typeof verificationBrowserEngineSchema>;
export const verificationBrowserProfileSchema = z.enum(['isolated', 'persistent']);
export type VerificationBrowserProfile = z.infer<typeof verificationBrowserProfileSchema>;
export const verificationBrowserViewportSchema = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[a-z0-9_-]+$/i)
    .optional(),
  width: z.number().int().min(240).max(3840),
  height: z.number().int().min(240).max(2160),
});
export type VerificationBrowserViewport = z.infer<typeof verificationBrowserViewportSchema>;
export const DEFAULT_QA_VIEWPORTS = [
  {name: 'desktop', width: 1280, height: 800},
  {name: 'mobile', width: 390, height: 844},
] as const satisfies readonly VerificationBrowserViewport[];

const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);
function browserUrl(value: string, protocols: readonly string[], loopbackOnly: boolean): URL | undefined {
  if (/[\s\p{Cc}\p{Cf}\\]/u.test(value)) return;
  const authority = /^[a-z]+:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || authority.includes('@')) return;
  const url = URL.parse(value);
  if (!url || !protocols.includes(url.protocol) || url.username || url.password) return;
  if (loopbackOnly && !loopbackHosts.has((/^\[::1\]|^[^:]+/i.exec(authority)?.[0] ?? '').toLowerCase())) return;
  return url;
}

export const verificationBrowserUrlSchema = z
  .string()
  .min(1)
  .max(512)
  .refine(value => !!browserUrl(value, ['http:', 'https:'], false));
export const verificationLoopbackUrlSchema = verificationBrowserUrlSchema.refine(
  value => !!browserUrl(value, ['http:', 'https:'], true),
);

export const verificationQaCallInputSchema = z.strictObject({
  focus: z.string().trim().min(1).max(800).optional(),
  url: verificationBrowserUrlSchema.optional(),
  scenarios: z.array(z.string().trim().min(1).max(400)).max(8).optional(),
});
export type VerificationQaCallInput = z.infer<typeof verificationQaCallInputSchema>;

export interface VerificationQaCallResult {
  status: 'ok' | 'error' | 'denied';
  code?: string;
  content: string;
  target?: string;
}

export const verificationQaBrowserSchema = z.strictObject({
  server: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[\w-]+$/)
    .optional(),
  engine: verificationBrowserEngineSchema.optional(),
  executablePath: z
    .string()
    .min(1)
    .max(512)
    .refine(value => !/[\p{Cc}\p{Cf}]/u.test(value) && /^(?:\/|[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/i.test(value))
    .optional(),
  headless: z.boolean().optional(),
  profileMode: verificationBrowserProfileSchema.optional(),
  cdpEndpoint: z
    .string()
    .min(1)
    .max(256)
    .refine(value => !!browserUrl(value, ['http:', 'https:', 'ws:', 'wss:'], true))
    .optional(),
  baseUrl: verificationBrowserUrlSchema.optional(),
  viewports: z.array(verificationBrowserViewportSchema).min(1).max(4).optional(),
  ignoreHttpsErrors: z.boolean().optional(),
  device: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[\w .()-]+$/)
    .optional(),
});
export type VerificationQaBrowser = z.infer<typeof verificationQaBrowserSchema>;
export interface VerificationBrowserServer {
  name: string;
  connected: boolean;
  kind: 'playwright' | 'chrome-devtools' | 'puppeteer' | 'other';
  toolCount: number;
}

export const verificationQaFindingSchema = z.object({
  scenario: z.string().max(200),
  symptom: z.string().max(300),
  evidenceId: z.string().max(160).optional(),
  file: z.string().max(200).optional(),
  line: z.number().int().positive().max(1_000_000).optional(),
  candidateModule: z.string().max(200).optional(),
  severity: z.enum(['blocking', 'advisory']),
});
export type VerificationQaFinding = z.infer<typeof verificationQaFindingSchema>;
export const verificationQaActivitySchema = z.object({
  phase: z.enum(['planning', 'probing', 'verdict']),
  step: count,
  maxSteps: count,
  tool: z.string().max(80).optional(),
  detail: z.string().max(200).optional(),
});
export type VerificationQaActivity = z.infer<typeof verificationQaActivitySchema>;

/** Recognize the host's `/verify rerun` follow-up in a user turn. */
export function isVerificationRerunPrompt(text: string): boolean {
  return /^Re-verify the (?:previous request|current changes) in this session\./.test(text);
}

/** Canonical workspace-relative paths for citing QA findings. */
export function normalizeVerificationQaPath(value: string): string | undefined {
  const path = value.replaceAll('\\', '/').replace(/^\.\//, '');
  if (
    path.length <= 200 &&
    /^[\p{L}\p{N}_. @+/-]+$/u.test(path) &&
    path.split('/').every(part => part && !['.', '..', '.git', '.cosmew', '.futryn', '.hannes'].includes(part))
  )
    return path;
}

const budgetSchema = z.strictObject({
  maxSteps: count.optional(),
  maxToolCalls: count.optional(),
  maxTokens: count.optional(),
  maxDurationMs: count.optional(),
  maxCostUSD: z.number().nonnegative().optional(),
});
export const verificationSettingsSchema = z.strictObject({
  mode: verificationModeSchema,
  budget: budgetSchema.optional(),
  independentReview: z.boolean().optional(),
  maxCorrectionRounds: z.number().int().min(0).max(3).optional(),
  exploratory: z.boolean().optional(),
  qaSubagent: verificationQaModeSchema.optional(),
  qaBlocking: z.boolean().optional(),
  qaModel: verificationQaModelSchema.optional(),
  qaBrowser: verificationQaBrowserSchema.optional(),
  isolateProbesToQa: z.boolean().optional(),
});
export type VerificationSettings = z.infer<typeof verificationSettingsSchema>;

export const VERIFICATION_MODE_DESCRIPTIONS: Record<VerificationMode, string> = {
  off: 'Finish without an extra verification step.',
  light: 'Use the evidence already gathered and follow up on clear failures.',
  strict: 'Look for up-to-date evidence for every requirement before calling it verified.',
  adaptive: 'Check routine work lightly and look for stronger evidence when the risk is higher.',
};

export const verificationOraclePathSchema = z
  .string()
  .min(1)
  .max(240)
  .refine(path => {
    const relative = path.replaceAll('\\', '/');
    return /^[\w./-]+$/.test(relative) && !relative.split('/').some(part => part === '..' || part === '');
  });
export const verificationProposalSchema = z.strictObject({
  sourceId: z
    .string()
    .max(64)
    .regex(/^(?:user|history):\d+$/),
  text: z.string().trim().min(1).max(500),
  command: z.string().trim().min(1).max(240).optional(),
  oracles: z.array(verificationOraclePathSchema).max(8).optional(),
});
export type VerificationProposal = z.infer<typeof verificationProposalSchema>;

const oracle = z.object({
  path: z.string(),
  canonicalPath: z.string().optional(),
  digest: z.string().optional(),
  editSeq: count.optional(),
  status: z.enum(['pinned', 'modified', 'unavailable', 'authorized_edit']),
});
export type VerificationOracle = z.infer<typeof oracle>;
const criterionStatus = z.enum(['pass', 'fail', 'unknown', 'blocked']);
const textLiteral = z.string().min(1).max(512);
export const httpMethodSchema = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD']);
export type HttpMethod = z.infer<typeof httpMethodSchema>;
export const mutatesHttp = (method: HttpMethod) => method !== 'GET' && method !== 'HEAD';
export const httpAssertionSchema = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.literal('status'), equals: z.number().int().min(100).max(599)}),
  z.strictObject({kind: z.literal('header'), name: z.string().regex(/^[a-z0-9-]{1,64}$/i), equals: textLiteral}),
  z.strictObject({kind: z.literal('body_contains'), text: textLiteral}),
  z.strictObject({
    kind: z.literal('json_equals'),
    path: z
      .string()
      .max(256)
      .regex(/^(?:\/(?:[^~\/]|~[01])*)*$/),
    equals: z
      .union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.unknown()), z.record(z.string(), z.unknown())])
      .refine(value => z.json().safeParse(value).success && JSON.stringify(value).length <= 512),
  }),
]);
export const screenAssertionSchema = z.discriminatedUnion('kind', [
  z.strictObject({kind: z.enum(['text_present', 'text_absent']), text: textLiteral}),
  z.strictObject({kind: z.literal('cursor_row'), equals: z.number().int().min(1).max(60)}),
  z.strictObject({kind: z.literal('cursor_col'), equals: z.number().int().min(1).max(300)}),
  z.strictObject({kind: z.literal('matches_regex'), pattern: z.string().min(1).max(200)}),
  z.strictObject({kind: z.literal('highlighted_contains'), text: z.string().min(1).max(200)}),
  z.strictObject({kind: z.literal('no_flicker'), maxRedrawBursts: z.number().int().min(0).max(20).optional()}),
]);
const mouseCol = z.number().int().min(1).max(300);
const mouseRow = z.number().int().min(1).max(120);
export const terminalStepSchema = z.union([
  z.strictObject({keys: z.string().min(1).max(256)}),
  z.strictObject({
    resize: z.strictObject({cols: z.number().int().min(10).max(160), rows: z.number().int().min(5).max(60)}),
  }),
  z.strictObject({waitFor: screenAssertionSchema}),
  z.strictObject({
    mouse: z.strictObject({
      action: z.enum(['click', 'double_click', 'wheel_up', 'wheel_down', 'drag']),
      col: mouseCol,
      row: mouseRow,
      button: z.enum(['left', 'middle', 'right']).optional(),
      toCol: mouseCol.optional(),
      toRow: mouseRow.optional(),
    }),
  }),
  z.strictObject({
    waitStable: z.strictObject({
      quietMs: z.number().int().min(50).max(5000),
      timeoutMs: z.number().int().min(100).max(15000).optional(),
    }),
  }),
]);
export const terminalStepsSchema = z.array(terminalStepSchema).max(32);
export type HttpAssertion = z.infer<typeof httpAssertionSchema>;
export type ScreenAssertion = z.infer<typeof screenAssertionSchema>;
export type TerminalProbeStep = z.infer<typeof terminalStepSchema>;

const runtimeCriterion = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('command'), command: z.string().optional(), text: textLiteral.optional()}),
  z.object({
    kind: z.literal('http'),
    url: z.string().optional(),
    path: z.string().optional(),
    method: httpMethodSchema.optional(),
    assertions: z.array(httpAssertionSchema).max(8),
  }),
  z.object({
    kind: z.literal('terminal'),
    command: z.string().optional(),
    keys: z.string().max(256).optional(),
    assertions: z.array(screenAssertionSchema).max(8),
  }),
  z.object({kind: z.literal('browser'), url: z.string().optional(), text: textLiteral.optional()}),
  z.object({
    kind: z.literal('desktop'),
    app: z.string().max(160).optional(),
    window: z.string().max(160).optional(),
    text: z.string().max(512).optional(),
  }),
  z.object({
    kind: z.literal('mobile'),
    device: z.string().max(160).optional(),
    app: z.string().max(160).optional(),
    text: z.string().max(512).optional(),
  }),
]);
export type RuntimeCriterion = z.infer<typeof runtimeCriterion>;

export const productSurfaceKindSchema = z.enum(['web', 'api', 'tui', 'cli', 'desktop', 'mobile']);
export const productSurfaceProfileSchema = z.object({
  surfaces: z.array(productSurfaceKindSchema).max(6),
  multiSurface: z.boolean(),
  signals: z.array(z.string().max(120)).max(12),
  launchHints: z.array(z.string().max(160)).max(6),
});
export type ProductSurfaceKind = z.infer<typeof productSurfaceKindSchema>;
export type ProductSurfaceProfile = z.infer<typeof productSurfaceProfileSchema>;

const processTarget = z.object({
  sessionId: z.string().max(160).optional(),
  processId: count.optional(),
  processSessionId: z.string().uuid().optional(),
  startedAt: count.optional(),
  runMarker: z.string().uuid().optional(),
});
const browserAction = z.enum(['navigate', 'interact', 'snapshot', 'telemetry', 'screenshot']);
export type BrowserProbeAction = z.infer<typeof browserAction>;
const visualObservation = z.object({
  width: count.optional(),
  height: count.optional(),
  format: z.string().max(16).optional(),
  decoded: z.boolean().optional(),
  blankScreen: z.boolean().optional(),
  blankKind: z.enum(['white', 'black', 'solid']).optional(),
  dominantColor: z.string().max(16).optional(),
  pixelDiffRatio: z.number().min(0).max(1).optional(),
  unchangedAfterAction: z.boolean().optional(),
  imageDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  referenceDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  visionStatus: z.enum(['pass', 'fail', 'uncertain', 'unavailable']).optional(),
  visionSummary: z.string().max(480).optional(),
  visionIssues: z
    .array(
      z.object({
        severity: z.enum(['low', 'medium', 'high']),
        area: z.string().max(80),
        description: z.string().max(240),
      }),
    )
    .max(8)
    .optional(),
  matchesReference: z.boolean().optional(),
});
const browserObservation = z.object({
  action: browserAction,
  observed: z.boolean(),
  urlConfirmed: z.boolean(),
  actionTrail: z.array(z.string().max(120)).max(16).optional(),
  consoleErrors: z.array(z.string().max(240)).max(12).optional(),
  pageErrors: z.array(z.string().max(240)).max(8).optional(),
  failedRequests: z
    .array(
      z.object({
        method: z.string().max(16).optional(),
        url: z.string().max(512),
        status: count.optional(),
        error: z.string().max(160).optional(),
      }),
    )
    .max(12)
    .optional(),
  layoutIssues: z
    .array(
      z.object({
        kind: z.enum(['horizontal_overflow', 'overlap', 'clipped_text', 'broken_image', 'empty_container']),
        detail: z.string().max(240),
        viewport: z.string().max(32).optional(),
      }),
    )
    .max(12)
    .optional(),
  serverLogs: z.string().max(4096).optional(),
  visual: visualObservation.optional(),
});
const uiAction = z.enum(['focus', 'interact', 'snapshot', 'screenshot', 'logs']);
export type UiProbeAction = z.infer<typeof uiAction>;
export type UiProbePlatform = 'desktop' | 'mobile';
const uiTarget = z.object({
  server: z.string().max(32),
  tool: z.string().max(100),
  sessionId: z.string().max(160).optional(),
  app: z.string().max(160).optional(),
  bundleId: z.string().max(160).optional(),
  window: z.string().max(160).optional(),
  deviceId: z.string().max(160).optional(),
  os: z.string().max(160).optional(),
  focusCallId: z.string().max(200).optional(),
});
const uiObservation = z.object({
  action: uiAction,
  observed: z.boolean(),
  targetConfirmed: z.boolean(),
  actionTrail: z.array(z.string().max(120)).max(16).optional(),
  crashLogs: z.array(z.string().max(240)).max(12).optional(),
  runtimeErrors: z.array(z.string().max(240)).max(8).optional(),
  orientation: z.enum(['portrait', 'landscape']).optional(),
  viewport: z.string().max(32).optional(),
  visual: visualObservation.optional(),
  error: z.string().max(256).optional(),
});
const probeBase = {
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  excerpt: z.string().max(4096),
  /** A dispatcher policy denial, recorded before any denied capability is used. */
  policyDenied: z.string().min(1).max(256).optional(),
  /** Display-safe reason for a dispatcher authorization denial in the issuing turn. */
  authorizationDenied: z.string().min(1).max(288).optional(),
};
const uiProbe = z.object({...probeBase, target: uiTarget, observation: uiObservation});
export const verificationProbeSchema = z.discriminatedUnion('kind', [
  z.object({
    ...probeBase,
    kind: z.literal('command'),
    target: processTarget.extend({command: z.string().max(32768), cwd: z.string().max(4096)}),
    observation: z.object({
      exitCode: z.number().int().nullable(),
      stdoutExcerpt: z.string().max(4096).optional(),
      stderrExcerpt: z.string().max(4096).optional(),
      runtimeErrors: z.array(z.string().max(240)).max(5).optional(),
      changedPaths: z.array(z.string().max(240)).max(16).optional(),
      orphanWarning: z.string().max(240).optional(),
      tests: z.object({runner: z.string(), passed: count, failed: count, skipped: count}).optional(),
      assertions: count.optional(),
      truncated: z.boolean(),
    }),
  }),
  z.object({
    ...probeBase,
    kind: z.literal('http'),
    target: processTarget.extend({
      taskId: z.string().uuid(),
      workspaceScoped: z.boolean(),
      origin: z.string().max(2048),
      url: z.string().max(2048),
      method: httpMethodSchema,
      testAuthDigest: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
      requestBodyDigest: z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .optional(),
    }),
    observation: z.object({
      status: count.optional(),
      serverLogs: z.string().max(4096).optional(),
      authKind: z.enum(['bearer', 'cookie', 'header']).optional(),
      marker: z.enum(['matched', 'absent', 'mismatch']).optional(),
      truncated: z.boolean().optional(),
      error: z.string().max(256).optional(),
    }),
    assertions: z.array(z.object({assertion: httpAssertionSchema, passed: z.boolean()})).max(8),
  }),
  z.object({
    ...probeBase,
    kind: z.literal('terminal'),
    target: processTarget.extend({
      command: z.string().max(32768),
      cwd: z.string().max(4096),
      keys: z.string().max(4096).optional(),
    }),
    observation: z.object({
      screen: z.string().max(20000),
      rows: count,
      cols: count,
      cursorRow: count,
      cursorCol: count.optional(),
      highlighted: z.array(z.string().max(240)).max(16).optional(),
      renderHealth: z
        .object({frameCount: count, redrawBursts: count, flickerDetected: z.boolean(), quietMs: count})
        .optional(),
      timeline: z
        .array(
          z.object({
            stepIndex: count,
            action: z.string().max(100),
            cursorRow: count,
            cursorCol: count,
            changedLines: z.array(z.string().max(240)).max(8),
            screenExcerpt: z.string().max(480).optional(),
          }),
        )
        .max(16)
        .optional(),
      error: z.string().max(256).optional(),
    }),
    assertions: z.array(z.object({assertion: screenAssertionSchema, passed: z.boolean()})).max(8),
  }),
  z.object({
    ...probeBase,
    kind: z.literal('browser'),
    target: z.object({
      server: z.string().max(32),
      tool: z.string().max(100),
      origin: z.string().max(2048).optional(),
      url: z.string().max(2048).optional(),
      sessionId: z.string().max(160).optional(),
      navigationCallId: z.string().max(200).optional(),
    }),
    observation: browserObservation,
  }),
  uiProbe.extend({kind: z.literal('desktop')}),
  uiProbe.extend({kind: z.literal('mobile')}),
]);
export type VerificationProbe = z.infer<typeof verificationProbeSchema>;
export type ProbeKind = VerificationProbe['kind'];

const BROWSER_ACTIONS: Record<BrowserProbeAction, ReadonlySet<string>> = {
  navigate: new Set([
    'browser_navigate',
    'navigate_page',
    'browser_navigate_back',
    'navigate',
    'puppeteer_navigate',
    'new_page',
  ]),
  interact: new Set([
    'browser_click',
    'browser_type',
    'browser_fill_form',
    'browser_select_option',
    'browser_press_key',
    'browser_hover',
    'browser_drag',
    'browser_handle_dialog',
    'browser_resize',
    'click',
    'fill',
    'fill_form',
    'hover',
    'press_key',
    'type_text',
    'select_option',
    'drag',
    'handle_dialog',
    'resize_page',
    'puppeteer_click',
    'puppeteer_fill',
    'puppeteer_select',
    'puppeteer_hover',
    'browser_wait_for',
    'browser_tabs',
    'browser_close',
    'browser_scroll',
    'browser_mouse_click_xy',
    'browser_mouse_drag_xy',
    'browser_mouse_move_xy',
    'browser_mouse_down',
    'browser_mouse_up',
    'browser_mouse_wheel',
    'select_page',
    'close_page',
    'wait_for',
    'emulate',
  ]),
  snapshot: new Set(['browser_snapshot', 'take_snapshot', 'snapshot', 'list_pages']),
  telemetry: new Set([
    'browser_console_messages',
    'list_console_messages',
    'get_console_message',
    'browser_network_requests',
    'list_network_requests',
    'get_network_request',
  ]),
  screenshot: new Set(['browser_take_screenshot', 'take_screenshot', 'screenshot', 'puppeteer_screenshot']),
};

export function browserProbeTool(name: string) {
  const match = /^mcp__([\w-]{1,32}?)__([\w-]{1,64})$/.exec(name);
  if (!match) return;
  const tool = match[2]!;
  for (const action of browserAction.options) {
    if (BROWSER_ACTIONS[action].has(tool)) return {server: match[1]!, action};
  }
}

const UI_ACTIONS: Record<UiProbePlatform, Record<UiProbeAction, readonly string[]>> = {
  desktop: {
    focus: [
      'desktop_launch',
      'desktop_open_app',
      'desktop_focus_window',
      'desktop_list_windows',
      'focus_window',
      'open_app',
      'launch_app',
      'list_windows',
      'app_focus',
      'window_focus',
    ],
    interact: [
      'desktop_click',
      'desktop_double_click',
      'desktop_type',
      'desktop_key',
      'desktop_press_key',
      'desktop_hotkey',
      'desktop_scroll',
      'desktop_drag',
      'desktop_menu',
      'desktop_resize_window',
      'window_click',
      'window_type',
      'window_key',
      'window_scroll',
      'window_drag',
      'window_resize',
    ],
    snapshot: [
      'desktop_accessibility_tree',
      'desktop_snapshot',
      'desktop_ui_tree',
      'accessibility_tree',
      'window_snapshot',
      'ui_tree',
    ],
    screenshot: ['desktop_screenshot', 'window_screenshot', 'capture_window', 'screen_capture'],
    logs: ['desktop_crash_logs', 'desktop_logs', 'app_logs', 'crash_logs'],
  },
  mobile: {
    focus: [
      'mobile_launch_app',
      'mobile_open_app',
      'mobile_select_device',
      'mobile_list_devices',
      'mobile_orientation',
      'simulator_launch',
      'emulator_launch',
      'device_launch_app',
      'adb_launch',
    ],
    interact: [
      'mobile_tap',
      'mobile_click',
      'mobile_type',
      'mobile_input_text',
      'mobile_swipe',
      'mobile_scroll',
      'mobile_drag',
      'mobile_press_key',
      'mobile_back',
      'mobile_rotate',
      'device_tap',
      'device_swipe',
      'device_type',
    ],
    snapshot: [
      'mobile_ui_hierarchy',
      'mobile_accessibility_tree',
      'mobile_snapshot',
      'device_ui_tree',
      'device_snapshot',
    ],
    screenshot: ['mobile_screenshot', 'device_screenshot', 'simulator_screenshot', 'emulator_screenshot'],
    logs: ['mobile_logs', 'mobile_logcat', 'mobile_crash_logs', 'device_logcat', 'device_logs', 'simulator_logs'],
  },
};

const uiTools = new Map<string, {platform: UiProbePlatform; action: UiProbeAction}>();
for (const platform of ['desktop', 'mobile'] as const) {
  for (const action of uiAction.options) {
    for (const tool of UI_ACTIONS[platform][action]) uiTools.set(tool, {platform, action});
  }
}

export function uiProbeTool(name: string) {
  const match = /^mcp__([\w-]{1,32}?)__([\w-]{1,64})$/.exec(name);
  const tool = match && uiTools.get(match[2]!);
  if (tool) return {...tool, server: match[1]!};
}

export const UI_PROBE_HINTS: Record<UiProbePlatform, string> = {
  desktop: 'Desktop UI verification requires a configured Desktop MCP adapter via /mcp.',
  mobile: 'Mobile UI verification requires a configured Mobile/Emulator MCP adapter via /mcp.',
};

export const BROWSER_PROBE_HINT = 'Add a browser MCP server in /mcp to verify web pages';
export const VERIFICATION_PROBE_TOOLS = ['verify_http', 'verify_terminal'] as const;
export function isVerificationProbeTool(name: string): boolean {
  return (VERIFICATION_PROBE_TOOLS as readonly string[]).includes(name);
}

const riskLevel = z.enum(['low', 'medium', 'high']);
const probePriority = z.enum([
  'ledger',
  'diagnostics',
  'command',
  'http',
  'terminal',
  'browser',
  'desktop',
  'mobile',
  'reviewer',
]);
export type VerificationRisk = z.infer<typeof riskLevel>;
export type VerificationProbePriority = z.infer<typeof probePriority>;
export const VERIFICATION_PROBE_LABELS: Record<VerificationProbePriority, string> = {
  ledger: 'Existing evidence',
  diagnostics: 'Language server diagnostics',
  command: 'Commands and tests',
  http: 'HTTP check',
  terminal: 'Terminal check',
  browser: 'Browser check',
  desktop: 'Desktop UI check',
  mobile: 'Mobile UI check',
  reviewer: 'Independent review',
};

export const verificationFindingSchema = z.strictObject({
  status: criterionStatus.exclude(['blocked']),
  summary: z.string().trim().min(1).max(600),
  evidenceIds: z.array(z.string().max(120)).max(12),
});
export type VerificationFinding = z.infer<typeof verificationFindingSchema>;

const criterion = z.object({
  id: z.string(),
  sourceId: z.string(),
  sourceDigest: z.string(),
  acceptedSeq: z.number().int(),
  text: z.string(),
  binding: z.boolean(),
  commands: z.array(z.string()).optional(),
  commandGroups: z.array(z.array(z.string())).optional(),
  runtime: runtimeCriterion.optional(),
  writePath: z.string().optional(),
  writePaths: z.array(z.string()).optional(),
  unresolvedProse: z.literal(true).optional(),
  risk: riskLevel.optional(),
  riskReasons: z.array(z.string()).optional(),
  probePriority: z.array(probePriority).optional(),
  requiresFreshEvidence: z.boolean().optional(),
  authorizedTestEdits: z.array(z.string()).max(16).optional(),
  modelProposedCheck: z.literal(true).optional(),
  flaky: z.literal(true).optional(),
  oracles: z.array(oracle),
  status: criterionStatus,
  reason: z.string(),
  evidenceIds: z.array(z.string()),
});
export type VerificationCriterion = z.infer<typeof criterion>;
export const MODEL_PROPOSED_CHECK_LABEL = 'Checked (model-proposed)';
export const authorizedTestPassLabel = (paths: readonly string[]) =>
  `✔ Passed (test edited as requested: ${paths.join(', ')} — not an independent oracle)`;
const evidence = z.object({
  id: z.string(),
  callId: z.string(),
  kind: z.enum(['check', 'write', 'diagnostic', 'probe']),
  generation: count,
  stale: z.boolean(),
  flaky: z.literal(true).optional(),
  status: criterionStatus,
  reason: z.string(),
  command: z.string().optional(),
  exitCode: z.number().int().optional(),
  digest: z.string().optional(),
  outputId: z.string().optional(),
  probe: verificationProbeSchema.optional(),
});
export type VerificationEvidence = z.infer<typeof evidence>;

export const verificationCoverageSchema = z.enum(['complete', 'partial', 'truncated', 'unavailable']);
export type VerificationCoverage = z.infer<typeof verificationCoverageSchema>;

export const verificationWorkspaceCheckpointSchema = z.object({
  coverage: verificationCoverageSchema,
  gitDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  workspaceDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  pathsIncomplete: z.literal(true).optional(),
  reopenedBaseline: z.literal(true).optional(),
});
export type VerificationWorkspaceCheckpoint = z.infer<typeof verificationWorkspaceCheckpointSchema>;

export const verificationWorkspaceObservationSchema = z.object({
  workspace: verificationWorkspaceCheckpointSchema,
  changedPaths: z.array(z.string()).max(64).optional(),
  unscopedChange: z.literal(true).optional(),
});
export type VerificationWorkspaceObservation = z.infer<typeof verificationWorkspaceObservationSchema>;

/** Bounded, redacted host observations and file paths to investigate. */
export const verificationDiagnosticSchema = z.object({
  symptoms: z.array(z.string().max(240)).max(12),
  reproSteps: z.array(z.string().max(200)).max(12),
  evidenceSnippets: z
    .array(
      z.object({source: z.string().max(64), evidenceId: z.string().max(160).optional(), detail: z.string().max(600)}),
    )
    .max(8),
  candidateModules: z.array(z.string().max(200)).max(12),
  regressedCriteria: z.array(z.string().max(160)).max(8).optional(),
});
export type VerificationDiagnostic = z.infer<typeof verificationDiagnosticSchema>;

export const verificationExploratorySchema = z.object({
  status: z.enum(['pass', 'fail', 'unknown', 'skipped']),
  scenariosPlanned: count,
  scenariosRun: count,
  summary: z.string().max(480),
  evidenceIds: z.array(z.string().max(160)).max(16),
  mode: verificationQaModeSchema.exclude(['off']).optional(),
  blocking: z.boolean().optional(),
  findings: z.array(verificationQaFindingSchema).max(8).optional(),
});
export type VerificationExploratory = z.infer<typeof verificationExploratorySchema>;

/** A settled host finding that prevents a verification pass. */
export function isBlockingVerificationQaFailure(exploratory?: VerificationExploratory | null): boolean {
  return (
    exploratory?.status === 'fail' &&
    exploratory.blocking === true &&
    exploratory.findings?.some(f => f.severity === 'blocking') === true
  );
}

export const verificationVerdictSchema = z.object({
  turnId: z.string(),
  mode: enabledModeSchema,
  risk: riskLevel.optional(),
  riskReasons: z.array(z.string()).optional(),
  probePriority: z.array(probePriority).optional(),
  diagnostic: verificationDiagnosticSchema.optional(),
  correctionRounds: count.optional(),
  maxCorrectionRounds: z.number().int().min(0).max(3).optional(),
  exploratory: verificationExploratorySchema.optional(),
  qaActivity: verificationQaActivitySchema.optional(),
  reviewer: verificationFindingSchema
    .extend({
      disagreement: z.literal(true).optional(),
      note: z.string().optional(),
    })
    .optional(),
  status: criterionStatus,
  workspaceCoverage: verificationCoverageSchema.optional(),
  workspaceDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  stopReason: z.enum([
    'in_progress',
    'verified',
    'reported',
    'budget',
    'repeated_failure',
    'flaky',
    'round_limit',
    'unavailable',
    'cancelled',
    'interrupted',
  ]),
  generation: count,
  criteria: z.array(criterion),
  evidence: z.array(evidence),
  required: count,
  passed: count,
  budget: z.object({
    limits: budgetSchema,
    used: z.object({
      steps: count,
      toolCalls: count,
      tokens: count,
      durationMs: count,
      knownCostUSD: z.number().nonnegative(),
    }),
    corrections: count,
  }),
});
export type VerificationVerdict = z.infer<typeof verificationVerdictSchema>;
export interface VerificationReviewRequest {
  selection: Selection;
  /** A fresh, bounded packet of redacted requirements and host observations. No parent messages. */
  observationPacket: string;
  budget: TurnBudget & {maxSteps: number; maxToolCalls: number; maxTokens: number; maxDurationMs: number};
  /** Context limit for each model request, independent of the session's cumulative token budget. */
  contextWindowTokens?: number;
  maxOutputTokens?: number;
  exploratory?: boolean;
  surface?: ProductSurfaceProfile;
  changedPaths?: string[];
  knownEvidenceIds?: string[];
  qaMode?: 'readonly' | 'interactive';
  qaModel?: VerificationQaModel;
  qaBrowser?: VerificationQaBrowser;
  liveServerUrls?: readonly string[];
  diffExcerpt?: string;
  /** Exact commands declared by binding terminal criteria that QA `verify_terminal` may run. */
  allowedTerminalCommands?: string[];
  /** Explicit origins declared by binding browser criteria that QA browser navigation may visit. */
  allowedBrowserOrigins?: string[];
  focus?: string;
  requestedScenarios?: readonly string[];
  onProgress?: (activity: VerificationQaActivity) => void;
  /** Deliver a dispatcher-authenticated probe receipt for an isolated runtime criterion. */
  onProbe?: (callId: string, probe: VerificationProbe, status?: 'ok' | 'error' | 'denied') => void;
}

export interface VerificationReviewerPort {
  /** One independent provider request without parent conversation state or retries.
   * A QA host may also collect authorized observations within the reserve.
   */
  review(
    request: VerificationReviewRequest,
    signal: AbortSignal,
  ): Promise<{
    finding?: VerificationFinding;
    exploratory?: VerificationExploratory;
    usage: z.infer<typeof usageSchema>;
    started?: false;
    stepsUsed?: number;
    toolCallsUsed?: number;
    /** Workspace-relative files independently confirmed by the reviewer host. */
    verifiedFiles?: string[];
    /** Workspace-relative files actually read or matched via QA read/grep tools in this run. */
    verifiedReadFiles?: string[];
    /** Actual provider selection when a QA model override was used. */
    selection?: Selection;
  }>;
}

export const verificationFreshnessSchema = z.enum(['current', 'pending', 'changed', 'unavailable']);
export type VerificationFreshness = z.infer<typeof verificationFreshnessSchema>;
export const verificationCheckStateSchema = z.enum(['verified', 'unmet', 'needs_recheck', 'unchecked', 'checking']);
export type VerificationCheckState = z.infer<typeof verificationCheckStateSchema>;
export const verificationRoundDeltaSchema = z.object({
  round: count,
  passed: count,
  required: count,
  status: criterionStatus,
  changedCriteria: z.array(z.string()).optional(),
});
export type VerificationRoundDelta = z.infer<typeof verificationRoundDeltaSchema>;
export const verificationOptionsSchema = z.strictObject({
  ...verificationSettingsSchema.pick({
    maxCorrectionRounds: true,
    exploratory: true,
    independentReview: true,
    qaSubagent: true,
    qaBlocking: true,
    isolateProbesToQa: true,
  }).shape,
  qaModel: verificationQaModelSchema.nullable().optional(),
  qaBrowser: verificationQaBrowserSchema.nullable().optional(),
});
export type VerificationOptions = z.infer<typeof verificationOptionsSchema>;

export interface VerificationBrowserConfigResult {
  applied: boolean;
  server?: string;
  message: string;
  snapshot: VerificationSnapshot;
}

export interface VerificationSnapshot {
  mode: VerificationMode;
  settingsMode: VerificationMode;
  verdict: VerificationVerdict | null;
  freshness?: VerificationFreshness;
  resumedFromMode?: VerificationMode;
  options?: VerificationOptions;
  rounds?: VerificationRoundDelta[];
  recheck?: {ran: number; skippedReason?: string};
}

export function projectVerificationCheckStatus(snapshot: VerificationSnapshot): {
  state: VerificationCheckState;
  shortLabel: string;
  detail: string;
  needsAction: boolean;
} {
  const {verdict, freshness} = snapshot;
  if (verdict?.stopReason === 'in_progress') {
    const activity = verdict.qaActivity;
    if (activity) {
      const tool = activity.tool && activity.tool.length <= 18 ? ` ${activity.tool}` : '';
      return {
        state: 'checking',
        shortLabel: `… QA ${activity.step}${activity.maxSteps ? `/${activity.maxSteps}` : ''}${tool}`,
        detail: activity.detail || 'QA verification is in progress.',
        needsAction: false,
      };
    }
    const round = verdict.correctionRounds;
    const limit = verdict.maxCorrectionRounds;
    return {
      state: 'checking',
      shortLabel: round !== undefined && limit !== undefined ? `… r${round}/${limit}` : '…',
      detail: 'Verification is in progress.',
      needsAction: false,
    };
  }
  if (!verdict)
    return {
      state: 'unchecked',
      shortLabel: 'Unchecked',
      detail: 'This session has no verification result.',
      needsAction: false,
    };
  const recheck = (shortLabel: string, detail: string) =>
    ({state: 'needs_recheck', shortLabel, detail, needsAction: true}) as const;
  if (freshness === 'changed') return recheck('↻ re-check', 'The workspace changed since the last verification.');
  if (verdict.stopReason === 'interrupted' || verdict.stopReason === 'cancelled')
    return recheck('⏸ interrupted', 'The previous verification was interrupted.');
  if (freshness === 'unavailable')
    return recheck('↻ re-check', 'Could not confirm the freshness of the previous verification.');
  if (
    (verdict.status === 'pass' || verdict.status === 'unknown') &&
    verdict.exploratory?.mode === 'interactive' &&
    verdict.exploratory.status === 'unknown'
  )
    return recheck('⚠ QA incomplete', verdict.exploratory.summary);
  if (verdict.status === 'pass') {
    if (freshness === 'pending')
      return recheck('… checking drift', 'Checking whether the previous passing result still applies.');
    const ratio = `${verdict.passed}/${verdict.required}`;
    return {state: 'verified', shortLabel: `✔ ${ratio}`, detail: `${ratio} criteria passed.`, needsAction: false};
  }
  if (verdict.status === 'fail' && isBlockingVerificationQaFailure(verdict.exploratory))
    return {state: 'unmet', shortLabel: '⚠ QA blocked', detail: verdict.exploratory!.summary, needsAction: true};
  const count = Math.max(0, verdict.required - verdict.passed);
  return {
    state: 'unmet',
    shortLabel: verdict.required ? `⚠ ${count} unmet` : '⚠ no criteria',
    detail: verdict.required
      ? `${verdict.passed}/${verdict.required} criteria passed.`
      : 'No binding criteria were available.',
    needsAction: true,
  };
}

export function formatResumeVerificationNotice(snapshot: VerificationSnapshot): string | null {
  const {verdict, resumedFromMode, mode, freshness} = snapshot;
  if (!verdict && !resumedFromMode) return null;
  const statusText = {pass: 'passed', fail: 'failed', blocked: 'was blocked', unknown: 'was inconclusive'};
  const prior = verdict
    ? `Previous verification ${statusText[verdict.status]} (${verdict.passed}/${verdict.required}).`
    : 'This session has no previous verification result.';
  const driftText = {
    current: 'The workspace matches the previous check.',
    changed: 'The workspace changed since the last verification.',
    unavailable: 'Could not confirm the freshness of the previous verification.',
    pending: 'Checking whether the previous result still applies.',
  };
  const interrupted = verdict?.stopReason === 'interrupted' || verdict?.stopReason === 'cancelled';
  const drift = freshness ? ` ${driftText[freshness]}` : '';
  const interruption = interrupted ? ' The previous verification was interrupted.' : '';
  const modeChange =
    resumedFromMode && resumedFromMode !== mode ? ` Verification mode changed from ${resumedFromMode} to ${mode}.` : '';
  return `${prior}${interruption}${drift}${modeChange} Use /verify check for mechanical checks or /verify rerun for a full review.`;
}
export type VerificationEvent =
  | {type: 'verification.started'; verdict: VerificationVerdict}
  | {type: 'verification.updated'; verdict: VerificationVerdict; continuing?: true}
  | {type: 'verification.completed'; verdict: VerificationVerdict};

/** Trusted dispatch metadata; never inferred from a tool's content. */
export const verificationObservationSchema = z.object({
  readPaths: z.array(z.string().max(200)).max(64).optional(),
  rootCommand: z.literal(true).optional(),
  probe: verificationProbeSchema.optional(),
  readOnlyPoll: z.literal(true).optional(),
  workspace: verificationWorkspaceCheckpointSchema.optional(),
  changedPaths: z.array(z.string()).max(64).optional(),
  unscopedChange: z.literal(true).optional(),
  diagnostics: z
    .array(z.object({path: z.string(), newErrors: count}))
    .max(64)
    .optional(),
});
export interface VerificationDispatch {
  /** Ask the dispatcher for structured file citations from this QA read/search. */
  qaReadPaths?: true;
  workspace?: {
    signal: AbortSignal;
    pinnedOracles(): readonly VerificationOracle[];
    restoredPins?(): readonly string[];
    previous(): VerificationWorkspaceCheckpoint | undefined;
    record(observation: VerificationWorkspaceObservation): void;
  };
  propose(proposal: VerificationProposal, signal?: AbortSignal): Promise<boolean>;
  runQa?(input: VerificationQaCallInput, signal?: AbortSignal): Promise<VerificationQaCallResult>;
}

export function recoveredVerification(
  recovery?: import('./recovery').RecoveredConversation,
): VerificationVerdict | null {
  for (const turn of [...(recovery?.turns ?? [])].reverse()) {
    const finishedIndex = turn.events.findIndex(e => e.data.type === 'turn.finished');
    const eventIndex = turn.events.findLastIndex(
      e =>
        e.data.type === 'verification.completed' ||
        e.data.type === 'verification.updated' ||
        e.data.type === 'verification.started',
    );
    const data = eventIndex >= 0 ? turn.events[eventIndex]?.data : undefined;
    if (!data || !('verdict' in data)) continue;
    if (
      data.type === 'verification.completed' &&
      (turn.state === 'completed' ||
        (finishedIndex >= 0 && eventIndex > finishedIndex) ||
        data.verdict.stopReason === 'cancelled' ||
        data.verdict.stopReason === 'interrupted')
    )
      return structuredClone(data.verdict);
    return structuredClone({...data.verdict, status: 'unknown', stopReason: 'interrupted'});
  }
  return null;
}
