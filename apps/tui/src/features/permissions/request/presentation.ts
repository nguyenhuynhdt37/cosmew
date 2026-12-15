import type {PermissionPromptRequest} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {isEscalation, permissionTitle, type PermissionChoice} from '../logic';
import {safeText, truncatePath, truncateText, wrapText} from '../../../ui/primitives/text-layout';
import {vietnamesePermissionTitle} from '../copy';
import type {TranslateFn} from '../types';

export interface RequestPresentationInput {
  request: PermissionPromptRequest;
  toolName?: string;
  workspace: string;
  items: readonly PermissionChoice[];
  language: UiLanguage;
  width: number;
  compact: boolean;
  veryShort: boolean;
  terse: boolean;
  tr: TranslateFn;
}

export interface RequestHeaderStatus {
  role: 'error' | 'warning';
  label: string;
}

export interface RequestPresentation {
  displayTitle: string;
  escalation: boolean;
  trust: boolean;
  edit: boolean;
  command: boolean;
  path: boolean;
  outside: boolean;
  highRisk: boolean;
  target: string;
  cwd: string;
  reason: string;
  justification?: string;
  sandbox?: string;
  identity: RegExpExecArray | null;
  targetRows: string[];
  inlineCommand: boolean;
  pathLabel: string;
  cwdPrefix: string;
  cwdLabel: string;
  justificationRows: string[];
  argumentsRaw?: string;
  firstArgument?: string;
  extraArguments?: string;
  alwaysRule?: string;
  compactRule?: string;
  extraTarget: string;
  headerStatus?: RequestHeaderStatus;
}

function resolveRequestCwd(request: PermissionPromptRequest, workspace: string): string {
  return (
    request.review?.cwd ??
    /^(?:Run in |Run WITHOUT SANDBOX in )(.+?)(?: · | \(outside the working directories\)|$)/.exec(
      request.action,
    )?.[1] ??
    /^Run from (.+)/.exec(request.reason)?.[1] ??
    workspace
  );
}

function resolveJustification(
  request: PermissionPromptRequest,
  escalation: boolean,
  reason: string,
  tr: TranslateFn,
): string | undefined {
  if (!escalation) return undefined;
  return safeText(
    request.review?.justification ??
      reason.split(" Model's reason: ")[1] ??
      (request.commandSandbox === 'excluded'
        ? 'sandbox.excludedCommands'
        : reason.startsWith('WITHOUT THE SANDBOX:')
          ? tr('The model gave no reason.', 'Mô hình chưa nêu lý do.')
          : reason),
  );
}

function resolveSandboxBanner(
  request: PermissionPromptRequest,
  escalation: boolean,
  tr: TranslateFn,
): string | undefined {
  if (escalation) {
    return tr('NO SANDBOX · Full user permissions', 'KHÔNG CÓ SANDBOX · Toàn quyền của người dùng');
  }
  if (request.commandSandbox === 'disabled') {
    return tr('Sandbox off · /sandbox to enable', 'Sandbox tắt · /sandbox để bật');
  }
  if (request.commandSandbox === 'sandboxed') {
    return tr('Sandbox on', 'Sandbox bật');
  }
  return undefined;
}

function computeArgumentsPresentation(
  request: PermissionPromptRequest,
  trust: boolean,
  width: number,
  tr: TranslateFn,
): {argumentsRaw?: string; firstArgument?: string; extraArguments?: string} {
  const argumentsRaw = request.review?.arguments === undefined ? undefined : safeText(request.review.arguments);
  if (argumentsRaw === undefined) return {};

  const argumentLabel = trust
    ? tr('Grants', 'Quyền')
    : request.capability === 'network.search'
      ? tr('Query', 'Truy vấn')
      : tr('Arguments', 'Tham số');
  const lines = argumentsRaw.split('\n');
  const preview = argumentsRaw.startsWith('{\n') ? lines[1]?.trim() || argumentsRaw : lines[0]!;
  const firstArgument = truncateText(`${argumentLabel}: ${preview}`, width);
  const fullPreview = `${argumentLabel}: ${preview}`;
  const previewFullyShown = firstArgument === fullPreview;

  let extraArguments: string | undefined;
  if (argumentsRaw.startsWith('{\n')) {
    const inner = lines.slice(1, lines.at(-1)?.trim() === '}' ? -1 : undefined);
    const rest = previewFullyShown && inner[0]?.trim() === preview ? inner.slice(1) : inner;
    const text = rest
      .map(line => line.trimEnd())
      .join('\n')
      .trim();
    extraArguments = text || undefined;
  } else if (!previewFullyShown) {
    extraArguments = `${argumentLabel}: ${argumentsRaw}`;
  } else if (lines.length > 1) {
    extraArguments = lines.slice(1).join('\n');
  }

  return {argumentsRaw, firstArgument, extraArguments};
}

export function computeRequestPresentation(input: RequestPresentationInput): RequestPresentation {
  const {request, toolName, workspace, items, language, width, compact, veryShort, terse, tr} = input;
  const title = permissionTitle(request, toolName);
  const displayTitle = language === 'vi' ? vietnamesePermissionTitle(title) : title;
  const escalation = isEscalation(request);
  const kind = request.capability;
  const trust = kind === 'settings.trust';
  const edit = kind === 'fs.write';
  const command = kind === 'process.execute';
  const path = edit || kind === 'fs.read' || trust;
  const outside =
    request.review?.outsideWorkspace ??
    /outside (?:the )?working directories/i.test(`${request.action} ${request.reason}`);
  const highRisk = request.riskLevel === 'high';
  const target = safeText(request.review?.target ?? request.target);
  const cwd = resolveRequestCwd(request, workspace);
  const reason = safeText(request.reason);
  const justification = resolveJustification(request, escalation, reason, tr);
  const sandbox = resolveSandboxBanner(request, escalation, tr);
  const identity = kind === 'mcp.call' ? /^mcp__(.+?)__(.+)$/.exec(target) : null;
  const targetRows = wrapText(target, width).map(line => line.trimEnd());
  const inlineCommand = command && !veryShort && targetRows.length > 1 && targetRows.length <= (compact ? 2 : 5);
  const pathLabel = truncatePath(target.replace(/\n/g, ' '), width);
  const cwdPrefix = tr('Cwd: ', 'Thư mục: ');
  const cwdLabel = truncatePath(safeText(cwd).replace(/\n/g, ' '), width - cwdPrefix.length);
  const justificationRows =
    justification === undefined || (veryShort && justification === 'NO SANDBOX')
      ? []
      : wrapText(`${tr('Reason', 'Lý do')}: ${justification}`, width).map(line => line.trimEnd());

  const {argumentsRaw, firstArgument, extraArguments} = computeArgumentsPresentation(request, trust, width, tr);

  const alwaysDescription = items.find(item => item.id === 'always')?.description;
  const alwaysRule =
    !alwaysDescription || language === 'en'
      ? alwaysDescription
      : trust
        ? 'Hỏi lại khi tệp thay đổi'
        : request.alwaysRule?.startsWith('domain:')
          ? alwaysDescription
          : `Cho phép: ${request.alwaysRule}`;

  const compactRule =
    !terse || !alwaysRule
      ? undefined
      : truncateText(
          safeText(
            request.alwaysRule?.startsWith('domain:')
              ? `${tr('Allow domain', 'Cho phép tên miền')}: ${request.alwaysRule.slice(7)}`
              : alwaysRule,
          ),
          width,
          'middle',
        );

  const extraTarget = path
    ? pathLabel === target
      ? ''
      : target
    : identity || inlineCommand
      ? ''
      : targetRows.slice(1).join('\n');

  const headerStatus: RequestHeaderStatus | undefined = outside
    ? {
        role: escalation ? 'error' : 'warning',
        label: tr('Outside working directories', 'Ngoài thư mục làm việc'),
      }
    : highRisk && !escalation
      ? {role: 'warning', label: tr('High risk', 'Rủi ro cao')}
      : undefined;

  return {
    displayTitle,
    escalation,
    trust,
    edit,
    command,
    path,
    outside,
    highRisk,
    target,
    cwd,
    reason,
    justification,
    sandbox,
    identity,
    targetRows,
    inlineCommand,
    pathLabel,
    cwdPrefix,
    cwdLabel,
    justificationRows,
    argumentsRaw,
    firstArgument,
    extraArguments,
    alwaysRule,
    compactRule,
    extraTarget,
    headerStatus,
  };
}
