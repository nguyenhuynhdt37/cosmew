import {FutrynError} from '@cosmew/contracts';
import {McpClient} from '../client/main';
import type {RemotePrompt} from '../client/types';
import type {McpServerSpec} from '../config/config';
import {exposePrompts, exposeTools, textOf} from './catalog-adapter';
import {pushUniqueServerWarning, type InternalConnectOptions, type LiveServer} from './types';

export async function connectHttp(
  spec: Extract<McpServerSpec, {transport: 'http'}>,
  options: InternalConnectOptions,
  signal?: AbortSignal,
  ownedSignal?: AbortSignal,
): Promise<LiveServer> {
  if (signal?.aborted || ownedSignal?.aborted) throw new FutrynError('CANCELLED');
  const client = new McpClient({
    endpoint: new URL(spec.url),
    serverName: spec.name,
    headers: spec.headers,
    redact: options.redact,
    timeoutMs: options.timeoutMs,
    samplingTimeoutMs: options.samplingTimeoutMs,
    elicitTimeoutMs: options.elicitTimeoutMs,
    fetch: options.fetch,
    authProvider: options.authProvider?.(spec),
    onDisconnect: options.onDisconnect,
    onToolsListChanged: options.onToolsListChanged,
    onPromptsListChanged: options.onPromptsListChanged,
    onResourcesListChanged: options.onResourcesListChanged,
    roots: options.roots,
    onSampling: options.onSampling,
    onElicitation: options.onElicitation,
    onElicitationComplete: options.onElicitationComplete,
  });
  const lifetime = new AbortController();
  const close = () => {
    lifetime.abort();
    ownedSignal?.removeEventListener('abort', onAbort);
    return client.close();
  };
  const onAbort = () => void close();
  const mergeSignal = (callSignal?: AbortSignal) => {
    const signals = [lifetime.signal, ...(ownedSignal ? [ownedSignal] : []), ...(callSignal ? [callSignal] : [])];
    return signals.length === 1 ? signals[0] : AbortSignal.any(signals);
  };
  ownedSignal?.addEventListener('abort', onAbort, {once: true});
  try {
    const connectSignal = mergeSignal(signal);
    const listed = await client.listTools(connectSignal);
    const listedPrompts = await client.listPrompts(connectSignal).catch(() => [] as RemotePrompt[]);
    for (const warning of client.warnings) {
      if (options.warnings) pushUniqueServerWarning(options.warnings, warning);
    }
    const tools = exposeTools(spec.name, listed, options.redact, options.warnings);
    const prompts = exposePrompts(spec.name, listedPrompts, options.redact);
    return {
      status: {
        name: spec.name,
        transport: 'http',
        state: 'connected',
        tools: tools.length,
        ...(prompts.length ? {prompts: prompts.length} : {}),
      },
      tools,
      prompts,
      call: async (tool, args, callSignal) => textOf(await client.call(tool, args, mergeSignal(callSignal))),
      listResources: async callSignal =>
        (await client.listResources(mergeSignal(callSignal))).map(item => ({server: spec.name, ...item})),
      listResourceTemplates: async callSignal =>
        (await client.listResourceTemplates(mergeSignal(callSignal))).map(item => ({server: spec.name, ...item})),
      readResource: (uri, callSignal) => client.readResource(uri, mergeSignal(callSignal)),
      getPrompt: (name, args, callSignal) => client.getPrompt(name, args, mergeSignal(callSignal)),
      refreshTools: async callSignal =>
        exposeTools(spec.name, await client.listTools(mergeSignal(callSignal)), options.redact, options.warnings),
      refreshPrompts: async callSignal =>
        exposePrompts(
          spec.name,
          await client.listPrompts(mergeSignal(callSignal)).catch(() => [] as RemotePrompt[]),
          options.redact,
        ),
      notifyRootsChanged: () => client.notifyRootsChanged(),
      close: () => close(),
    };
  } catch (error) {
    lifetime.abort();
    ownedSignal?.removeEventListener('abort', onAbort);
    await client.close().catch(() => undefined);
    throw error;
  }
}
