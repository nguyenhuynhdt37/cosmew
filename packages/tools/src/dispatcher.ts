import {readOptimizationFlags} from '@cosmew/contracts';
import type {
  CheckpointFile,
  CommandOutputChunk,
  HookRanEvent,
  Message,
  ProjectInstructionKind,
  SubagentEvent,
  ToolCall,
  ToolDescriptor,
  ToolPort,
  VerificationDispatch,
} from '@cosmew/contracts';
import {
  clonePlainJson,
  isToolDiscoveryDenied,
  sandboxConfig,
  type ToolDispatcherOptions,
  type ToolOutput,
} from './context';
import {createHandlers} from './handlers';
import {verificationHttpHandler, verificationTerminalHandler} from './handlers/verification-probes';
import type {ToolHandler} from './handlers/types';
import {verificationPlanDescriptor} from './handlers/verification-plan';
import {InstructionReader} from './handlers/instructions';
import {McpToolSource} from './handlers/mcp';
import {mcpResourceHandler} from './handlers/mcp-resource';
import {toolSearchHandler} from './handlers/tool-search';
import {ToolOrchestrator} from './orchestrator';
import {ApplyPatchRuntime} from './runtimes/apply-patch';
import {FileSystemRuntime} from './runtimes/filesystem';
import {verificationLiveServerUrls} from './exec/verification-browser';
import {OutputPresentation, outputPermissionContext} from './output-archive';
export {
  commandGrantTarget,
  type ApprovalDecision,
  type ApprovalRequest,
  type CheckpointRestore,
  type ToolAuditRecord,
  type ToolDispatcherOptions,
} from './context';
export {globDescriptor, grepDescriptor} from './builtin/search';
export {readDescriptor} from './builtin/read';
export {editDescriptor, multieditDescriptor, writeDescriptor} from './handlers/file-edit';

/** Composition-owned registrations. Exposure is discovery metadata, never permission. */
export class ToolRegistry {
  private readonly entries = new Map<string, {handler: ToolHandler; exposed: boolean}>();
  register(handler: ToolHandler, exposed = true): void {
    const {name} = handler.descriptor;
    if (!/^[a-z][a-z0-9_]{0,99}$/.test(name) || this.entries.has(name))
      throw new Error('Invalid or duplicate tool identity');
    this.entries.set(name, {handler, exposed});
  }
  get(name: string) {
    return this.entries.get(name);
  }
  descriptors(): ToolDescriptor[] {
    const out: ToolDescriptor[] = [];
    for (const entry of this.entries.values()) {
      if (entry.exposed && (entry.handler.discoverable?.() ?? entry.handler.available())) {
        out.push(clonePlainJson(entry.handler.descriptor));
      }
    }
    return out;
  }
  availableNames(): string[] {
    const out: string[] = [];
    for (const [name, entry] of this.entries) {
      if (entry.exposed && entry.handler.available()) out.push(name);
    }
    return out;
  }
}

/** Exact names only: no native-runtime aliases, fallbacks or unregistered handlers. */
const TOOL_NAME_HINTS: Readonly<Record<string, string>> = {
  bash: 'exec_command',
  shell: 'exec_command',
  run_command: 'exec_command',
  execute_command: 'exec_command',
  view_file: 'read',
  read_file: 'read',
  edit_file: 'edit',
  str_replace_editor: 'edit',
  str_replace: 'edit',
  write_file: 'write',
  create_file: 'write',
  search_files: 'grep',
  ripgrep: 'grep',
  find_files: 'glob',
  list_files: 'glob',
  ls: 'glob',
  todowrite: 'update_plan',
  todo_write: 'update_plan',
};

export class ToolRouter {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly mcp?: McpToolSource,
    private readonly isVisible?: (name: string) => boolean,
  ) {}
  resolve(name: string): {handler: ToolHandler} | ToolOutput {
    const dynamic = this.mcp?.resolve(name);
    if (dynamic) {
      if (!dynamic.available())
        return (
          dynamic.unavailable ?? {
            status: 'error',
            code: 'TOOL_UNAVAILABLE',
            content: 'The MCP tool is no longer connected.',
          }
        );
      return {handler: dynamic};
    }
    const entry = this.registry.get(name);
    if (!entry || !entry.exposed) {
      const lower = name.toLowerCase();
      const hint = Object.hasOwn(TOOL_NAME_HINTS, lower) ? TOOL_NAME_HINTS[lower] : undefined;
      const content =
        hint && this.isHintAvailable(hint)
          ? `Unknown tool "${name}". Use "${hint}" instead.`
          : `Unknown tool "${name}". Available: ${this.names().join(', ')}.`;
      return {
        status: 'error',
        code: 'UNKNOWN_TOOL',
        content,
      };
    }
    if (!entry.handler.available())
      return (
        entry.handler.unavailable ?? {status: 'error', code: 'TOOL_UNAVAILABLE', content: 'The tool is unavailable.'}
      );
    return {handler: entry.handler};
  }
  private isHintAvailable(name: string): boolean {
    const entry = this.registry.get(name);
    if (!entry || !entry.exposed || !entry.handler.available()) return false;
    return this.isVisible ? this.isVisible(name) : true;
  }
  private names(): string[] {
    const extra: ToolDescriptor[] = this.mcp?.descriptors() ?? [];
    const names = [...this.registry.descriptors().map(d => d.name), ...extra.map(d => d.name)];
    return this.isVisible ? names.filter(name => this.isVisible!(name)) : names;
  }
}

/** Compatible ToolPort facade; composition only. All invocations use the same orchestrator. */
export class ToolDispatcher implements ToolPort {
  private readonly registry = new ToolRegistry();
  private readonly mcpTools: McpToolSource;
  private readonly orchestrator: ToolOrchestrator;
  private readonly instructions: InstructionReader;
  private readonly probes: Map<string, ToolHandler>;
  private readonly filesystem: FileSystemRuntime;
  private readonly outputPresentation?: OutputPresentation;
  constructor(private readonly options: ToolDispatcherOptions) {
    if (readOptimizationFlags().outputFolding && options.outputArchive) {
      this.outputPresentation = new OutputPresentation(options.redact);
      options = {
        ...options,
        outputArchive: {
          ...options.outputArchive,
          store: this.outputPresentation.wrapStore(options.outputArchive.store),
        },
      };
    }
    const filesystem = new FileSystemRuntime(options);
    this.filesystem = filesystem;
    this.mcpTools = new McpToolSource(options);
    for (const handler of createHandlers(options, filesystem))
      this.registry.register(this.outputPresentation?.wrapHandler(handler) ?? handler);
    this.registry.register(toolSearchHandler(options, this.mcpTools));
    this.registry.register(mcpResourceHandler(options));
    this.probes = new Map(
      [verificationHttpHandler(options), verificationTerminalHandler(options)].map(handler => [
        handler.descriptor.name,
        handler,
      ]),
    );
    this.orchestrator = new ToolOrchestrator(
      options,
      new ToolRouter(this.registry, this.mcpTools, name => !isToolDiscoveryDenied(options, name)),
      this.probes,
      () => this.verificationBrowserTools(),
      platform => (platform === 'desktop' ? this.verificationDesktopTools() : this.verificationMobileTools()),
      (path, signal) => this.verificationOracle(path, signal),
    );
    this.instructions = new InstructionReader(options, this.orchestrator, filesystem);
  }
  descriptors() {
    // Exposure is separate from invocation: explicit slash/mentions and direct calls still use the dispatcher.
    const execDenied = isToolDiscoveryDenied(this.options, 'exec_command');
    const builtin = this.registry
      .descriptors()
      .filter(
        d =>
          d.name !== 'restore_checkpoint' &&
          (d.name !== 'skill' || !!this.options.skills?.instructions()) &&
          !isToolDiscoveryDenied(this.options, d.name) &&
          (d.name !== 'write_stdin' || !execDenied || this.verificationHasBackgroundTask()),
      );
    const builtinNames = new Set(builtin.map(d => d.name));
    const remote = this.mcpTools.descriptors().filter(tool => !builtinNames.has(tool.name));
    return [...builtin, ...remote];
  }

  hiddenToolNames(): readonly string[] {
    const offered = new Set(this.descriptors().map(d => d.name));
    const hidden: string[] = [];
    for (const name of this.registry.availableNames()) {
      if (name === 'restore_checkpoint') continue;
      if (name === 'skill' && !this.options.skills?.instructions()) continue;
      if (!offered.has(name)) hidden.push(name);
    }
    for (const name of this.mcpTools.validNames()) {
      if (!offered.has(name) && !hidden.includes(name)) hidden.push(name);
    }
    return hidden;
  }

  outputArchiveAvailable(outputId: string): boolean {
    const archive = this.options.outputArchive;
    if (!archive?.store.has) return false;
    try {
      const scope = archive.scope();
      return (
        !!scope.session &&
        archive.policy?.() !== 'deny' &&
        !isToolDiscoveryDenied(this.options, 'tool_output') &&
        archive.store.has(scope, outputId, outputPermissionContext(this.options))
      );
    } catch {
      return false;
    }
  }
  verificationPlan() {
    return isToolDiscoveryDenied(this.options, 'verification_plan') ? undefined : verificationPlanDescriptor;
  }

  verificationHasBackgroundTask(): boolean {
    const owner = this.options.sessionId?.();
    const {commands} = this.options;
    return (
      !!owner &&
      !!commands?.backgroundTasks?.().some(task => {
        if (task.status !== 'running') return false;
        const session = commands.session?.(task.id);
        return !!session && 'ownerSessionId' in session && session.ownerSessionId === owner;
      })
    );
  }

  verificationLiveServerUrls(): readonly string[] {
    return verificationLiveServerUrls(this.options);
  }

  verificationProbes() {
    const config = sandboxConfig(this.options);
    if (config.readOnly || config.permissionMode === 'plan' || this.options.analysisOnly?.()) return [];
    return [...this.probes.values()]
      .filter(
        handler =>
          handler.available() &&
          !isToolDiscoveryDenied(this.options, handler.descriptor.name) &&
          (handler.descriptor.name !== 'verify_terminal' || !isToolDiscoveryDenied(this.options, 'exec_command')),
      )
      .map(handler => handler.descriptor);
  }

  verificationMcpDescriptors() {
    const config = sandboxConfig(this.options);
    if (config.readOnly || config.permissionMode === 'plan' || this.options.analysisOnly?.()) return [];
    return [
      ...new Set([
        ...this.verificationBrowserTools(),
        ...this.verificationDesktopTools(),
        ...this.verificationMobileTools(),
      ]),
    ].flatMap(name => {
      const handler = this.mcpTools.resolve(name);
      return handler ? [handler.descriptor] : [];
    });
  }

  verificationBrowserTools() {
    return this.mcpTools.verificationBrowserTools();
  }

  verificationDesktopTools() {
    return this.mcpTools.verificationDesktopTools();
  }

  verificationMobileTools() {
    return this.mcpTools.verificationMobileTools();
  }

  async verificationSurface() {
    return this.options.verificationSurface?.();
  }

  async verificationChangedPaths(): Promise<readonly string[]> {
    const config = sandboxConfig(this.options);
    if (config.readOnly || config.permissionMode === 'plan' || this.options.analysisOnly?.()) return [];
    return (await this.options.verificationChangedPaths?.()) ?? [];
  }

  verificationWorkspace(dispatch: VerificationDispatch) {
    return this.orchestrator.verificationWorkspace(dispatch);
  }

  verificationOracle(path: string, signal?: AbortSignal) {
    return this.instructions.verificationOracle(path, signal);
  }

  commandsReady(): boolean {
    return this.registry.get('exec_command')?.handler.available() === true;
  }
  invoke(
    call: ToolCall,
    signal?: AbortSignal,
    onOutput?: (chunk: CommandOutputChunk) => void,
    onEvent?: (event: SubagentEvent | HookRanEvent) => void,
    verification?: VerificationDispatch,
  ) {
    const invoke = () => this.orchestrator.invoke(call, signal, onOutput, onEvent, false, undefined, verification);
    if (this.outputPresentation && ['read', 'exec_command', 'write_stdin'].includes(call.name))
      return this.outputPresentation.invoke(call, invoke);
    return invoke();
  }
  previewCheckpointRestore(
    changes: CheckpointFile[],
    acceptsInverse: (changes: CheckpointFile[]) => boolean,
  ): string[] | undefined {
    const runtime = new ApplyPatchRuntime(this.options);
    const config = sandboxConfig(this.options);
    if (
      !runtime.available() ||
      config.readOnly ||
      config.permissionMode === 'plan' ||
      this.options.analysisOnly?.() ||
      this.options.toolPolicy?.('restore_checkpoint') === 'deny'
    )
      return;
    try {
      const inverse = runtime.inverse(runtime.verifyRestore(changes, true));
      return acceptsInverse(inverse) ? inverse.map(file => this.options.redact(file.path)) : undefined;
    } catch {
      return undefined;
    }
  }

  invokeCheckpointRestore(id: string, mode: 'rewind' | 'one-step', signal?: AbortSignal) {
    return this.orchestrator.invoke(
      {id: crypto.randomUUID(), name: 'restore_checkpoint', input: {id}},
      signal,
      undefined,
      undefined,
      false,
      mode,
    );
  }
  invokeUserSkill(name: string, signal?: AbortSignal) {
    return this.orchestrator.invoke(
      {id: crypto.randomUUID(), name: 'skill', input: {name}},
      signal,
      undefined,
      undefined,
      true,
    );
  }
  hydrateSessionMessages(messages: readonly Message[], options?: {clear?: boolean}): void {
    this.filesystem.hydrateSessionMessages(messages, options);
  }

  readInstruction(path: string, maxBytes: number, signal?: AbortSignal, kind?: ProjectInstructionKind) {
    return this.instructions.readInstruction(path, maxBytes, signal, kind);
  }
}
