import {uiProbeTool, type UiProbePlatform, type VerificationProbe} from '@cosmew/contracts';
import type {ToolOutput} from '../context';
import {probeDigest, probeText} from '../handlers/verification-probes';
import {detectRuntimeErrors} from './runtime-errors';
import {inspectScreenshotAttachment} from './visual-inspect';

type UiProbe = Extract<VerificationProbe, {kind: UiProbePlatform}>;
type UiObservation = UiProbe['observation'];
type Redact = (text: string) => string;
type Fields = Partial<Record<Field, string>>;
type Focus = {
  identity: string;
  sessionId: string;
  callId: string;
  fields: Fields;
  confirmed: boolean;
  verification: boolean;
  trail: string[];
  previousImage?: Uint8Array;
  actedSinceImage?: boolean;
};

const selectors = ['app', 'bundleId', 'window', 'deviceId', 'os'] as const;
const fields = [...selectors, 'orientation', 'viewport'] as const;
type Field = (typeof fields)[number];
const aliases = {
  app: ['app', 'appname', 'application', 'applicationname', 'package', 'packagename', 'applicationid', 'apppackage'],
  bundleId: ['bundleid', 'bundleidentifier'],
  window: ['window', 'windowtitle', 'windowname', 'windowid'],
  deviceId: ['device', 'deviceid', 'devicename', 'serial', 'deviceserial', 'udid', 'emulatorid', 'simulatorid'],
  os: ['os', 'operatingsystem'],
  orientation: ['orientation'],
  viewport: ['viewport'],
} satisfies Record<Field, string[]>;
const fieldFor = new Map(fields.flatMap(field => aliases[field].map(alias => [alias, field] as const)));
const normalizedKey = (key: string) => key.toLowerCase().replace(/[ _-]/g, '');
const fieldKey = (key: string) => fieldFor.get(normalizedKey(key));
const targetHeading = /^#{2,3} (?:UI )?(?:target|metadata)\s*$/i;
const bodyHeading =
  /^#{2,3} (?:snapshot|accessibility (?:snapshot|tree)|ui (?:tree|hierarchy|snapshot)|hierarchy|(?:crash |system )?logs?|logcat)\s*$/i;
const crash =
  /\b(?:FATAL EXCEPTION|AndroidRuntime|ANR in|EXC_BAD_ACCESS|EXC_CRASH|SIGABRT|SIGSEGV|NSException|Terminating app due to uncaught exception|Unhandled exception|Crash report)\b/i;
const maxReport = 65536;
const platforms = ['desktop', 'mobile'] as const;
const maxPreviousImage = 1024 * 1024;

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
}

function comparable(field: Field, left: string, right: string) {
  return field === 'deviceId' ? left === right : left.toLowerCase() === right.toLowerCase();
}

const dimension = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

// A viewport is `WIDTHxHEIGHT` with positive integer sides, from {width, height} or a string.
function viewportValue(raw: unknown): string | undefined {
  const size = record(raw);
  const match = typeof raw === 'string' ? /^\s*(\d{1,7})\s*[x×]\s*(\d{1,7})\s*$/i.exec(raw) : undefined;
  const [width, height] = size ? [size.width, size.height] : match ? [Number(match[1]), Number(match[2])] : [];
  if (dimension(width) && dimension(height)) return `${width}x${height}`;
}

function readFields(records: Record<string, unknown>[], redact: Redact, preview = false) {
  const values: Fields = {};
  let invalid = false;
  for (const source of records) {
    for (const [key, raw] of Object.entries(source)) {
      const field = fieldKey(key);
      if (!field) continue;
      if (raw === undefined || raw === null) continue;
      const value =
        field === 'viewport'
          ? viewportValue(raw)
          : typeof raw === 'number' && normalizedKey(key) === 'windowid'
            ? String(raw)
            : raw;
      const limit = field === 'viewport' ? 32 : 160;
      const safe =
        typeof value === 'string'
          ? probeText(redact, value, limit * 4 + 4)
              .trim()
              .replace(/\s*[\r\n\t]+\s*/g, ' ')
          : '';
      const normalized = field === 'orientation' ? safe.toLowerCase() : safe;
      const prior = values[field];
      if (
        !normalized ||
        (!preview &&
          (safe !== (typeof value === 'string' ? value.trim() : value) ||
            normalized.length > limit ||
            /\[redacted\]/i.test(safe))) ||
        (field === 'orientation' && !['portrait', 'landscape'].includes(normalized))
      ) {
        invalid = true;
        continue;
      }
      if (prior && !comparable(field, prior, normalized)) invalid = true;
      else values[field] = normalized.slice(0, limit);
    }
  }
  return {values, invalid};
}

function targetRecords(input: unknown) {
  const value = record(input);
  if (!value) return [];
  return [value, record(value.target), record(value.metadata)].filter(source => source !== undefined);
}

function displayValue(value: string) {
  return /[,()=]/.test(value) ? JSON.stringify(value) : value;
}

export function uiApprovalContext(
  toolName: string,
  input: unknown,
  redact: Redact,
  selected?: Fields,
): string | undefined {
  const tool = uiProbeTool(toolName);
  if (!tool) return;
  const values = {...selected, ...readFields(targetRecords(input), redact, true).values};
  const label = tool.platform === 'desktop' ? 'Desktop UI' : 'Mobile UI';
  const entries = (['deviceId', 'app', 'bundleId', 'window', 'os'] as const).flatMap(field =>
    values[field] ? [(field === 'deviceId' ? 'device' : field) + '=' + displayValue(values[field])] : [],
  );
  return label + ' (' + (entries.join(', ') || 'adapter-selected target') + ')';
}

function objectReport(text: string) {
  if (!text.startsWith('{')) return;
  try {
    return record(JSON.parse(text));
  } catch {
    // Only an entire JSON envelope can supply report metadata.
  }
}

function reportText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.slice(0, maxReport);
  if (Array.isArray(value) || record(value)) return JSON.stringify(value).slice(0, maxReport);
}

function logText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.slice(0, maxReport);
  if (!Array.isArray(value)) return;
  return value
    .slice(0, 256)
    .flatMap(item => {
      const text = typeof item === 'string' ? item : record(item)?.message;
      return typeof text === 'string' ? [text.slice(0, 1024)] : [];
    })
    .join('\n')
    .slice(0, maxReport);
}

function snapshotBody(report: Record<string, unknown> | undefined) {
  return (
    report?.snapshot ??
    report?.accessibilityTree ??
    report?.accessibility_tree ??
    report?.uiHierarchy ??
    report?.ui_hierarchy ??
    report?.tree ??
    report?.hierarchy
  );
}

// The tree of a JSON text report, without the target fields that describe it.
function envelopeBody(envelope: Record<string, unknown>) {
  const body = snapshotBody(envelope);
  if (body !== undefined) return reportText(body);
  const tree = Object.fromEntries(Object.entries(envelope).filter(([key]) => key !== 'target' && key !== 'metadata'));
  return Object.keys(tree).length ? reportText(tree) : undefined;
}

function uiReport(output: ToolOutput, action: UiObservation['action'], redact: Redact) {
  const text = probeText(value => value, output.mcpReport?.text ?? output.content, maxReport).trimStart();
  const structured = record(output.mcpReport?.structuredContent);
  const envelope = objectReport(text.trim());
  const lines = envelope ? [] : text.split('\n');
  const header: Record<string, string>[] = [];
  const explicitHeader = targetHeading.test(lines[0] ?? '');
  let index = explicitHeader ? 1 : 0;
  for (; index < lines.length && index < 16; index++) {
    const field = /^([A-Za-z _-]{1,32}):[ \t]*(.*)$/.exec(lines[index]!);
    if (!field || !fieldKey(field[1]!)) break;
    header.push({[field[1]!]: field[2]!});
  }
  // A text snapshot must delimit its heading from the body. Never scan node lines or
  // trailing JSON for target fields. Structured MCP metadata has its own transport field.
  const heading = bodyHeading.test(lines[index] ?? '');
  const separated = heading || (explicitHeader && index < lines.length && !lines[index]!.trim());
  const body = lines
    .slice(index + (heading ? 1 : 0))
    .join('\n')
    .trim();
  const declaredSnapshot =
    record(envelope?.target) || record(envelope?.metadata) || snapshotBody(envelope) !== undefined;
  const json = structured ?? (action !== 'snapshot' || declaredSnapshot ? envelope : undefined);
  const metadata = readFields([...(action !== 'snapshot' || separated ? header : []), ...targetRecords(json)], redact);
  const excerpt =
    action === 'snapshot'
      ? (reportText(snapshotBody(json)) ??
        // A JSON tree whose metadata travels separately, or that declares none, is the snapshot.
        (envelope ? envelopeBody(envelope) : undefined) ??
        (header.length && !separated ? text : body))
      : action === 'screenshot'
        ? (reportText(json?.visibleText ?? json?.visible_text) ?? '')
        : body;
  const logReport = action === 'snapshot' ? structured : json;
  const log = logReport?.logs ?? logReport?.crashLogs ?? logReport?.logcat;
  const stderr = logText(logReport?.stderr);
  const stdout = logText(logReport?.stdout);
  const logs = [logText(log), stderr, stdout, action === 'logs' ? body : undefined]
    .filter(Boolean)
    .join('\n')
    .slice(0, maxReport);
  return {metadata, excerpt, logs, stderr};
}

function incompatible(left: Fields, right: Fields) {
  return selectors.some(field => left[field] && right[field] && !comparable(field, left[field], right[field]));
}

function identifies(platform: UiProbePlatform, values: Fields) {
  return platform === 'desktop' ? !!(values.app || values.bundleId || values.window) : !!values.deviceId;
}

function confirms(platform: UiProbePlatform, target: Fields, report: Fields) {
  return identifies(platform, report) && selectors.every(field => field === 'os' || !target[field] || !!report[field]);
}

function screenshotVisual(output: ToolOutput, focus: Focus) {
  const {visual, image} = inspectScreenshotAttachment(output, focus.previousImage);
  if (visual && !focus.actedSinceImage) delete visual.unchangedAfterAction;
  // A capture that cannot be retained ends the comparison chain. Diffing the next capture
  // against an older image would attribute every change in between to the next action.
  focus.previousImage = image && image.byteLength <= maxPreviousImage ? image.slice() : undefined;
  focus.actedSinceImage = false;
  return visual;
}

export class UiObservations {
  private static readonly byConnection = new WeakMap<object, UiObservations>();

  static forConnection(connection: object | undefined): UiObservations {
    if (!connection) return new UiObservations();
    let observations = this.byConnection.get(connection);
    if (!observations) {
      observations = new UiObservations();
      this.byConnection.set(connection, observations);
    }
    return observations;
  }

  private readonly current = new Map<string, Focus>();
  // A server can expose both platforms. An in-flight call on it can change either target.
  private readonly inFlight = new Map<string, {count: number; overlap: boolean}>();

  denialReceipt(
    tool: string,
    input: unknown,
    identity: string | undefined,
    sessionId: string | undefined,
    redact: Redact,
  ): ((denial: {authorizationDenied: string; policyDenied?: string}) => UiProbe) | undefined {
    const ui = uiProbeTool(tool);
    if (!ui) return;
    const requested = readFields(targetRecords(input), redact);
    if (requested.invalid) return;
    const focus = this.current.get(ui.platform + ':' + ui.server);
    const selected =
      ui.action !== 'focus' &&
      focus?.confirmed &&
      focus.identity === identity &&
      focus.sessionId === sessionId &&
      !this.inFlight.has(ui.server) &&
      !incompatible(requested.values, focus.fields)
        ? focus.fields
        : {};
    const target = {
      server: ui.server,
      tool,
      ...(sessionId && sessionId.length <= 160 ? {sessionId} : {}),
      ...selected,
      ...requested.values,
    };
    return denial => ({
      kind: ui.platform,
      target,
      observation: {action: ui.action, observed: false, targetConfirmed: false},
      excerpt: '',
      digest: probeDigest([target, denial]),
      ...denial,
    });
  }

  approvalContext(
    tool: string,
    input: unknown,
    identity: string | undefined,
    sessionId: string | undefined,
    redact: Redact,
  ): {target: string; valid?(): boolean} | undefined {
    const ui = uiProbeTool(tool);
    if (!ui) return;
    const key = ui.platform + ':' + ui.server;
    const focus = this.current.get(key);
    const requested = readFields(targetRecords(input), redact);
    const useSelection =
      ui.action !== 'focus' &&
      focus?.confirmed &&
      focus.identity === identity &&
      focus.sessionId === sessionId &&
      !this.inFlight.has(ui.server) &&
      !requested.invalid &&
      !incompatible(requested.values, focus.fields) &&
      selectors.some(field => focus.fields[field] && !requested.values[field]);
    const target = uiApprovalContext(tool, input, redact, useSelection ? focus.fields : undefined)!;
    if (!useSelection) return {target};
    const trail = focus.trail;
    return {
      target,
      valid: () => this.current.get(key) === focus && focus.trail === trail && !this.inFlight.has(ui.server),
    };
  }

  begin(
    tool: string,
    callId: string,
    input: unknown,
    identity: string | undefined,
    sessionId: string | undefined,
    redact: Redact,
    track: boolean,
    verification = track,
  ) {
    const ui = uiProbeTool(tool);
    const server = ui?.server ?? /^mcp__([\w-]{1,32}?)__/.exec(tool)?.[1];
    if (!server) return;
    const keys = platforms.map(platform => platform + ':' + server);
    const invalidate = () => {
      for (const key of keys) this.current.delete(key);
    };
    const pending = this.inFlight.get(server) ?? {count: 0, overlap: false};
    if (++pending.count > 1) pending.overlap = true;
    this.inFlight.set(server, pending);
    const differentOwner = keys.some(key => {
      const focus = this.current.get(key);
      return focus && (focus.identity !== identity || focus.sessionId !== sessionId);
    });
    if (!track || !ui || pending.overlap || differentOwner) invalidate();
    const key = ui?.platform + ':' + server;
    const owned = this.current.get(key);
    if (owned && !verification) {
      owned.verification = false;
      owned.previousImage = undefined;
    }
    const isFocus = ui?.action === 'focus';
    if (isFocus) this.current.delete(key);
    const requested = track && ui ? readFields(targetRecords(input), redact) : undefined;

    return (output?: ToolOutput): UiProbe | undefined => {
      if (--pending.count === 0) this.inFlight.delete(server);
      if (!ui || !requested) return;
      if (!output) {
        invalidate();
        return;
      }
      const {platform, action} = ui;
      const observed = output.status === 'ok';
      const observation: UiObservation = {action, observed, targetConfirmed: false};
      const target: UiProbe['target'] = {server, tool, ...(sessionId && sessionId.length <= 160 ? {sessionId} : {})};
      const report = uiReport(output, action, redact);
      const actual = report.metadata.values;
      const expected = isFocus ? requested.values : (owned?.fields ?? {});
      const mismatched =
        requested.invalid ||
        report.metadata.invalid ||
        incompatible(expected, requested.values) ||
        incompatible(expected, actual) ||
        incompatible(requested.values, actual) ||
        // An interaction naming a new target needs a matching report before it can extend the chain.
        (!isFocus && selectors.some(field => requested.values[field] && !expected[field] && !actual[field]));
      if (mismatched || (!observed && action === 'interact')) this.current.delete(key);
      if (
        observed &&
        !mismatched &&
        !pending.overlap &&
        identity &&
        target.sessionId &&
        callId.length <= 200 &&
        (isFocus || owned)
      ) {
        const selected = {...expected, ...requested.values, ...actual};
        if (identifies(platform, selected)) {
          const focus: Focus = isFocus
            ? {
                callId,
                identity,
                sessionId: target.sessionId,
                fields: selected,
                confirmed: false,
                verification,
                trail: [],
              }
            : owned!;
          const confirmed = confirms(platform, selected, actual);
          if (selectors.some(field => field !== 'os' && selected[field] && !focus.fields[field]))
            focus.confirmed = false;
          focus.fields = selected;
          const name = tool.slice(`mcp__${server}__`.length);
          focus.trail = [...focus.trail, probeText(redact, `${action} ${name}`, 120)].slice(-16);
          focus.confirmed ||= confirmed;
          if (focus.verification) {
            observation.targetConfirmed = confirmed;
            observation.actionTrail = focus.trail;
            for (const field of selectors) if (selected[field]) target[field] = selected[field];
            if (!isFocus) target.focusCallId = focus.callId;
            if (selected.orientation === 'portrait' || selected.orientation === 'landscape')
              observation.orientation = selected.orientation;
            if (selected.viewport) observation.viewport = selected.viewport;
            if (action === 'interact') focus.actedSinceImage = true;
            if (action === 'screenshot') observation.visual = screenshotVisual(output, focus);
            if (report.logs) {
              const crashes = new Set<string>();
              for (const line of report.logs.split('\n')) {
                if (crash.test(line)) crashes.add(probeText(redact, line.trim(), 240));
                if (crashes.size === 12) break;
              }
              if (crashes.size) observation.crashLogs = [...crashes];
              const errors = detectRuntimeErrors(report.stderr ?? '', report.logs, redact);
              if (errors.length) observation.runtimeErrors = errors;
            }
          }
          if (!this.current.has(key) && this.current.size >= 64) this.current.delete(this.current.keys().next().value!);
          this.current.set(key, focus);
        }
      }
      if (!verification) return;
      if (!observed) observation.error = probeText(redact, output.content, 256);
      const excerpt = probeText(redact, report.excerpt);
      return {
        kind: platform,
        target,
        observation,
        digest: probeDigest([target, observation, excerpt]),
        excerpt,
      };
    };
  }
}
