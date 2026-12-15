import type {Provider} from '@cosmew/contracts';
import {Invalid, defaultAuthForProtocol, defaultCatalogForProtocol, type HostProviderEntry} from './types';

// Writing: text edits that keep the rest of the user's file (comments, other tables) untouched.

const tomlString = (value: string) => JSON.stringify(value);
const tomlKey = (key: string) => (/^[A-Za-z0-9_-]+$/.test(key) ? key : tomlString(key));

/** TOML text of one provider definition, the inverse of `loadHostConfig` for the fields it writes. */
export function renderProviderToml(entry: HostProviderEntry): string {
  const {provider, tokenCommand: command} = entry;
  const head = `model_providers.${tomlKey(provider.id)}`;
  const lines = [`[${head}]`, `name = ${tomlString(provider.name)}`, `base_url = ${tomlString(provider.baseURL)}`];
  lines.push(`wire_api = ${tomlString(provider.protocol)}`);
  if (
    (provider.protocol === 'chat' || (provider.protocol === 'azure' && provider.azure?.apiMode === 'chat')) &&
    provider.streamUsage === false
  )
    lines.push('stream_usage = false');
  const defaultCatalog = defaultCatalogForProtocol(provider.protocol);
  if (provider.catalog !== defaultCatalog && !(provider.catalog === 'manual' && provider.models?.length))
    lines.push(`catalog = ${tomlString(provider.catalog)}`);
  if (provider.envKey) lines.push(`env_key = ${tomlString(provider.envKey)}`);
  if (provider.envKeyInstructions) lines.push(`env_key_instructions = ${tomlString(provider.envKeyInstructions)}`);
  const defaultAuth = defaultAuthForProtocol(provider.protocol, Boolean(provider.envKey));
  if (provider.auth === 'none') lines.push('requires_auth = false');
  else if (!command && provider.auth !== 'oauth' && provider.auth !== 'command' && provider.auth !== defaultAuth)
    lines.push(`auth_mode = ${tomlString(provider.auth)}`);
  if (provider.vertex) {
    lines.push(`project_id = ${tomlString(provider.vertex.projectId)}`);
    lines.push(`location = ${tomlString(provider.vertex.location)}`);
    if (provider.vertex.credentialFile) lines.push(`credential_file = ${tomlString(provider.vertex.credentialFile)}`);
  }
  if (provider.streamIdleTimeoutMs !== undefined)
    lines.push(`stream_idle_timeout_ms = ${provider.streamIdleTimeoutMs}`);
  if (provider.requestMaxRetries !== undefined) lines.push(`request_max_retries = ${provider.requestMaxRetries}`);
  if (provider.streamMaxRetries !== undefined) lines.push(`stream_max_retries = ${provider.streamMaxRetries}`);
  if (provider.modelCatalogURL) lines.push(`model_catalog_url = ${tomlString(provider.modelCatalogURL)}`);
  if (provider.models?.length) lines.push(`models = [${provider.models.map(tomlString).join(', ')}]`);
  if (provider.replayReasoning) lines.push('replay_reasoning = true');
  if (provider.aws) {
    lines.push('', `[${head}.aws]`, `region = ${tomlString(provider.aws.region)}`);
    if (provider.aws.profile) lines.push(`profile = ${tomlString(provider.aws.profile)}`);
  }
  if (provider.azure) {
    lines.push('', `[${head}.azure]`);
    if (provider.azure.apiVersion) lines.push(`api_version = ${tomlString(provider.azure.apiVersion)}`);
    if (provider.azure.apiMode) lines.push(`api_mode = ${tomlString(provider.azure.apiMode)}`);
    if (provider.azure.useDeploymentBasedUrls !== undefined)
      lines.push(`use_deployment_based_urls = ${provider.azure.useDeploymentBasedUrls}`);
  }
  const table = (name: string, values: Record<string, string> | undefined) => {
    if (!values || !Object.keys(values).length) return;
    lines.push('', `[${head}.${name}]`);
    for (const [key, value] of Object.entries(values)) lines.push(`${tomlKey(key)} = ${tomlString(value)}`);
  };
  table('query_params', provider.queryParams);
  table('http_headers', provider.httpHeaders);
  table('env_http_headers', provider.envHttpHeaders);
  const declaration = (name: string, value: NonNullable<Provider['reasoning']>) => {
    lines.push('', `[${head}.${name}]`);
    if (value.supported !== undefined) lines.push(`supported = ${value.supported}`);
    if (value.efforts) lines.push(`efforts = [${value.efforts.map(tomlString).join(', ')}]`);
    if (value.budgets) {
      lines.push('', `[${head}.${name}.budgets]`);
      for (const [level, tokens] of Object.entries(value.budgets)) lines.push(`${tomlKey(level)} = ${tokens}`);
    }
  };
  if (provider.reasoning) {
    declaration('reasoning', provider.reasoning);
    for (const [id, value] of Object.entries(provider.reasoning.models ?? {}))
      declaration(`reasoning.models.${tomlKey(id)}`, value);
  }
  if (command) {
    lines.push('', `[${head}.auth]`, `command = ${tomlString(command.command)}`);
    if (command.args.length) lines.push(`args = [${command.args.map(tomlString).join(', ')}]`);
    lines.push(`timeout_ms = ${command.timeoutMs}`, `refresh_interval_ms = ${command.refreshIntervalMs}`);
  }
  return lines.join('\n') + '\n';
}

const parseToml = (text: string) => Bun.TOML.parse(text) as Record<string, unknown>;
const providerTables = (parsed: Record<string, unknown>) => (parsed.model_providers ?? {}) as Record<string, unknown>;

/** Append a provider table. Throws when the id is already defined in the text. */
export function appendProvider(text: string, entry: HostProviderEntry): string {
  if (Object.hasOwn(providerTables(parseToml(text)), entry.provider.id)) throw new Invalid('provider already defined');
  const separator = text.length && !text.endsWith('\n\n') ? (text.endsWith('\n') ? '\n' : '\n\n') : '';
  const next = text + separator + renderProviderToml(entry);
  parseToml(next);
  return next;
}

function tableHeader(line: string): Record<string, unknown> | undefined {
  if (!line.trimStart().startsWith('[')) return;
  try {
    return parseToml(line);
  } catch {
    // An array continuation or multiline string can contain a line beginning with '['.
    return;
  }
}

function rewriteProvider(text: string, id: string, entry?: HostProviderEntry): string {
  const before = parseToml(text);
  const known = providerTables(before);
  if (!Object.hasOwn(known, id)) {
    if (entry) throw new Invalid('provider no longer exists');
    return text;
  }
  if (entry && entry.provider.id !== id && Object.hasOwn(known, entry.provider.id)) {
    throw new Invalid('provider already defined');
  }
  let inProvider = false;
  let inserted = false;
  const pieces: string[] = [];
  for (const line of text.split(/(?<=\n)/)) {
    const header = tableHeader(line);
    if (header) {
      inProvider = Object.hasOwn(providerTables(header), id);
      if (inProvider) {
        if (entry && !inserted) {
          pieces.push(renderProviderToml(entry));
          inserted = true;
        }
        continue;
      }
    }
    if (!inProvider || /^\s*(?:#|$)/.test(line)) pieces.push(line);
  }
  const next = pieces.join('');
  // Reject ambiguous syntax rather than risk rewriting another table or a multiline value.
  delete known[id];
  if (entry) known[entry.provider.id] = providerTables(parseToml(renderProviderToml(entry)))[entry.provider.id];
  if (!Object.keys(known).length) delete before.model_providers;
  const after = parseToml(next);
  if (!Object.keys(providerTables(after)).length) delete after.model_providers;
  if (!Bun.deepEquals(before, after)) throw new Invalid('provider must be declared in its own TOML table');
  return next;
}

/** Remove a provider's tables while preserving comments and unrelated settings. */
export function removeProvider(text: string, id: string): string {
  return rewriteProvider(text, id);
}

/** Replace an existing provider's tables in place, preserving comments and unrelated settings. */
export function replaceProvider(text: string, previousId: string, entry: HostProviderEntry): string {
  return rewriteProvider(text, previousId, entry);
}
