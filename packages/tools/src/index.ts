export {
  ToolDispatcher,
  commandGrantTarget,
  type ApprovalDecision,
  type ApprovalRequest,
  type CheckpointRestore,
  type ToolAuditRecord,
  type ToolDispatcherOptions,
} from './dispatcher';
export {
  editDescriptor,
  globDescriptor,
  grepDescriptor,
  multieditDescriptor,
  readDescriptor,
  writeDescriptor,
} from './dispatcher';
export {LIMITS} from './limits';
export {execDescriptor, EXEC_LIMITS} from './exec/command';
export {HeadTailBuffer, plainTerminalText} from './exec/output';
export {COSMEW_INJECTED_NODE_ENV, isInjectedNodeEnv} from './exec/node-env';
export {
  SeatbeltRuntime,
  UnsupportedRuntime,
  platformCommandRuntime,
  commandBackendFromEnv,
  secretPathRegexes,
  type SeatbeltOptions,
} from './exec/runtime';
export type {CommandOutcome, CommandRequest, CommandRuntime, RuntimeAvailability} from '@cosmew/contracts';
export {likelySandboxDenied} from './exec/sandbox-denial';
export {NativeCommandRuntime, NATIVE_LIMITS, type NativeRuntimeOptions} from './exec/native';
export {sandboxDependencies, findExecutable, shellArgvForPlatform} from './exec/native-sandbox-env';
export {
  BubblewrapSandbox,
  BWRAP_PROXY_PORT,
  BWRAP_PROXY_PORT_HEX,
  BWRAP_PROXY_URL,
  BWRAP_PROXY_SOCKET_GUEST,
  type BubblewrapOptions,
} from './exec/bubblewrap';
export {DEFAULT_SANDBOX_CONFIG, type SandboxConfig} from './context';
export {
  SandboxProxy,
  proxyEnvironment,
  isPrivateAddress,
  parseConnectTarget,
  type ProxyEvent,
  type ProxyTarget,
  type SandboxProxyOptions,
} from './exec/proxy';

export {validateImageAttachment} from './builtin/read-media';
export {
  HookExecutor,
  CURATED_HOOK_TEMPLATES,
  buildSampleHookInput,
  searchHookTemplates,
  type HookExecutorOptions,
} from './hooks';
export type {FormatterOverride} from './runtimes/formatters';
export {TerminalScreen} from './exec/terminal-screen';
