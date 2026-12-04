import {readOptimizationFlags} from '@cosmew/contracts';
import type {
  CheckpointFile,
  CommandOutputChunk,
  HookRanEvent,
  ProjectInstructionKind,
  SubagentEvent,
  ToolCall,
  ToolDescriptor,
  ToolPort,
  VerificationDispatch,
} from '@cosmew/contracts';
import {sandboxConfig, type ToolDispatcherOptions} from './context';
import {createHandlers} from './handlers';
import {verificationHttpHandler, verificationTerminalHandler} from './handlers/verification-probes';
import type {ToolHandler} from './handlers/types';
import {verificationPlanDescriptor} from './handlers/verification-plan';
import {verificationQaDescriptor} from './handlers/verification-qa';
import {InstructionReader} from './handlers/instructions';
import {McpToolSource} from './handlers/mcp';
import {mcpResourceHandler} from './handlers/mcp-resource';
import {toolSearchHandler} from './handlers/tool-search';
import {ToolRegistry} from './registry';
import {ToolRouter} from './router';
import {isLspTool, ToolOrchestrator} from './orchestrator';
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

/** Compatible ToolPort facade; composition only. All invocations use the same orchestrator. */
export class ToolDispatcher implements ToolPort {
  private readonly registry = new ToolRegistry();
  private readonly mcpTools: McpToolSource;
  private readonly orchestrator: ToolOrchestrator;
  private readonly instructions: InstructionReader;
  private readonly probes: Map<string, ToolHandler>;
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
      new ToolRouter(this.registry, this.mcpTools),
      this.probes,
      () => this.verificationBrowserTools(),
      platform => (platform === 'desktop' ? this.verificationDesktopTools() : this.verificationMobileTools()),
      (path, signal) => this.verificationOracle(path, signal),
    );
    this.instructions = new InstructionReader(options, this.orchestrator, filesystem);
  }
  descriptors() {
    // Exposure is separate from invocation: explicit slash/mentions still use the dispatcher.
    const builtin = this.registry
      .descriptors()
      .filter(
        d =>
          d.name !== 'restore_checkpoint' &&
          (d.name !== 'skill' || !!this.options.skills?.instructions()) &&
          (!isLspTool(d.name) || this.options.toolPolicy?.(d.name) !== 'deny'),
      );
    const remote = this.mcpTools.descriptors().filter(tool => !builtin.some(existing => existing.name === tool.name));
    return [...builtin, ...remote];
  }

  outputArchiveAvailable(outputId: string): boolean {
    const archive = this.options.outputArchive;
    if (!archive?.store.has) return false;
    try {
      const scope = archive.scope();
      return (
        !!scope.session &&
        archive.policy?.() !== 'deny' &&
        this.options.toolPolicy?.('tool_output') !== 'deny' &&
        archive.store.has(scope, outputId, outputPermissionContext(this.options))
      );
    } catch {
      return false;
    }
  }
  verificationPlan() {
    return this.options.toolPolicy?.('verification_plan') === 'deny' ? undefined : verificationPlanDescriptor;
  }

  verificationQa(): ToolDescriptor | undefined {
    const config = sandboxConfig(this.options);
    if (
      config.readOnly ||
      config.permissionMode === 'plan' ||
      this.options.analysisOnly?.() ||
      this.options.toolPolicy?.('verify_qa') === 'deny'
    )
      return;
    return verificationQaDescriptor;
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
          this.options.toolPolicy?.(handler.descriptor.name) !== 'deny' &&
          (handler.descriptor.name !== 'verify_terminal' || this.options.toolPolicy?.('exec_command') !== 'deny'),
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
  readInstruction(path: string, maxBytes: number, signal?: AbortSignal, kind?: ProjectInstructionKind) {
    return this.instructions.readInstruction(path, maxBytes, signal, kind);
  }
}
