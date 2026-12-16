import {readOptimizationFlags} from '@cosmew/contracts';
import type {
  CheckpointFile,
  CommandOutputChunk,
  HookRanEvent,
  Message,
  ProjectInstructionKind,
  SubagentEvent,
  ToolCall,
  ToolPort,
} from '@cosmew/contracts';
import {
  commandGrantTarget,
  isToolDiscoveryDenied,
  sandboxConfig,
  type ApprovalDecision,
  type ApprovalRequest,
  type CheckpointRestore,
  type ToolAuditRecord,
  type ToolDispatcherOptions,
} from '../context/main';
import {readDescriptor} from '../builtin/read';
import {globDescriptor, grepDescriptor} from '../builtin/search';
import {editDescriptor, multieditDescriptor, writeDescriptor} from '../handlers/fs/file-edit';
import {InstructionReader} from '../handlers/instructions';
import {createHandlers} from '../handlers/main';
import {McpToolSource} from '../handlers/mcp/mcp-handler';
import {mcpResourceHandler} from '../handlers/mcp/mcp-resource';
import {toolSearchHandler} from '../handlers/mcp/tool-search';
import {OutputPresentation, outputPermissionContext} from '../output/output-archive';
import {ApplyPatchRuntime} from '../runtimes/apply-patch';
import {FileSystemRuntime} from '../runtimes/filesystem';
import {ToolOrchestrator} from './orchestrator';
import {ToolRegistry, ToolRouter} from './router';

export {
  commandGrantTarget,
  editDescriptor,
  globDescriptor,
  grepDescriptor,
  multieditDescriptor,
  readDescriptor,
  ToolRegistry,
  ToolRouter,
  writeDescriptor,
  type ApprovalDecision,
  type ApprovalRequest,
  type CheckpointRestore,
  type ToolAuditRecord,
  type ToolDispatcherOptions,
};

/** Lớp facade tương thích ToolPort; chỉ dùng để ghép nối. Mọi lệnh gọi đều qua cùng orchestrator. */
export class ToolDispatcher implements ToolPort {
  private readonly registry = new ToolRegistry();
  private readonly mcpTools: McpToolSource;
  private readonly orchestrator: ToolOrchestrator;
  private readonly instructions: InstructionReader;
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
    this.orchestrator = new ToolOrchestrator(
      options,
      new ToolRouter(this.registry, this.mcpTools, name => !isToolDiscoveryDenied(options, name)),
    );
    this.instructions = new InstructionReader(options, this.orchestrator, filesystem);
  }
  descriptors() {
    // Hiển thị tool tách biệt với thực thi: lệnh slash/mention tường minh và gọi trực tiếp vẫn qua dispatcher.
    const execDenied = isToolDiscoveryDenied(this.options, 'exec_command');
    const builtin = this.registry
      .descriptors()
      .filter(
        d =>
          d.name !== 'restore_checkpoint' &&
          (d.name !== 'skill' || !!this.options.skills?.instructions()) &&
          !isToolDiscoveryDenied(this.options, d.name) &&
          (d.name !== 'write_stdin' || !execDenied || this.hasRunningBackgroundTask()),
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
  private hasRunningBackgroundTask(): boolean {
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

  commandsReady(): boolean {
    return this.registry.get('exec_command')?.handler.available() === true;
  }
  invoke(
    call: ToolCall,
    signal?: AbortSignal,
    onOutput?: (chunk: CommandOutputChunk) => void,
    onEvent?: (event: SubagentEvent | HookRanEvent) => void,
  ) {
    const invoke = () => this.orchestrator.invoke(call, signal, onOutput, onEvent, false, undefined);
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
