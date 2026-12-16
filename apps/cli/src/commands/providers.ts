import {FutrynError, type Account} from '@cosmew/contracts';
import {loadHostConfig, providerPresets, reservedProviderIds} from '@cosmew/models';
import type {Application} from '../bootstrap/startup';
import {ask} from '../shared/input';
import {check, fail, list, numberOption, output, pairs, progress, str, type CliOptions} from './main-options';

async function handleProvidersAdd(app: Application, argument: string | undefined, options: CliOptions): Promise<void> {
  // Ghi `[model_providers.<id>]` vào tệp config.toml cấp người dùng (ADR 0046), cùng tệp người dùng tự sửa thủ công.
  const id = argument ?? (await ask('Configuration ID'));
  const preset = providerPresets.find(p => p.id === id);
  const protocol =
    str(options, 'protocol') ??
    preset?.protocol ??
    (await ask('Protocol: chat, responses, anthropic, gemini, azure, bedrock, vertex, vertex-anthropic', 'chat'));
  const awsRegion = str(options, 'aws-region');
  const awsProfile = str(options, 'aws-profile');
  const gcpProject = str(options, 'gcp-project');
  const gcpLocation = str(options, 'gcp-location');
  const credentialFile = str(options, 'credential-file');
  const azureApiVersion = str(options, 'azure-api-version');
  const azureApiMode = str(options, 'azure-api-mode');
  const hasDerivedBaseUrl =
    (protocol === 'bedrock' && !!awsRegion) ||
    ((protocol === 'vertex' || protocol === 'vertex-anthropic') && !!gcpProject && !!gcpLocation);
  const url =
    str(options, 'url') ??
    preset?.baseURL ??
    (hasDerivedBaseUrl ? undefined : await ask('Provider base URL (e.g. https://gateway.example/v1)'));
  const authCommand = str(options, 'auth-command');
  const azureTable: Record<string, unknown> = {
    ...(azureApiVersion ? {api_version: azureApiVersion} : {}),
    ...(azureApiMode ? {api_mode: azureApiMode} : {}),
    ...(options['azure-deployment-urls'] === true ? {use_deployment_based_urls: true} : {}),
  };
  const raw: Record<string, unknown> = {
    name: str(options, 'name') ?? preset?.name ?? id,
    ...(url ? {base_url: url} : {}),
    wire_api: protocol,
    ...(awsRegion ? {aws: {region: awsRegion, ...(awsProfile ? {profile: awsProfile} : {})}} : {}),
    ...(gcpProject ? {project_id: gcpProject} : {}),
    ...(gcpLocation ? {location: gcpLocation} : {}),
    ...(credentialFile ? {credential_file: credentialFile} : {}),
    ...(Object.keys(azureTable).length ? {azure: azureTable} : {}),
    ...(str(options, 'auth-mode') ? {auth_mode: str(options, 'auth-mode')} : {}),
    ...(str(options, 'catalog') ? {catalog: str(options, 'catalog')} : {}),
    ...(str(options, 'env-key') ? {env_key: str(options, 'env-key')} : {}),
    ...(str(options, 'models')
      ? {
          models: str(options, 'models')!
            .split(',')
            .map(m => m.trim())
            .filter(Boolean),
        }
      : {}),
    ...(str(options, 'catalog-url') ? {model_catalog_url: str(options, 'catalog-url')} : {}),
    ...(list(options, 'header').length ? {http_headers: pairs(list(options, 'header'))} : {}),
    ...(list(options, 'env-header').length ? {env_http_headers: pairs(list(options, 'env-header'))} : {}),
    ...(list(options, 'query').length ? {query_params: pairs(list(options, 'query'))} : {}),
    ...(str(options, 'idle-timeout-ms') ? {stream_idle_timeout_ms: numberOption(options, 'idle-timeout-ms', 0)} : {}),
    ...(str(options, 'request-retries') ? {request_max_retries: numberOption(options, 'request-retries', 0)} : {}),
    ...(str(options, 'stream-retries') ? {stream_max_retries: numberOption(options, 'stream-retries', 0)} : {}),
    ...(options['no-auth'] === true || str(options, 'auth') === 'none' ? {requires_auth: false} : {}),
    ...(options['replay-reasoning'] === true ? {replay_reasoning: true} : {}),
    ...(authCommand ? {auth: {command: authCommand, args: list(options, 'auth-arg')}} : {}),
  };
  const loaded = loadHostConfig({model_providers: {[id]: raw}}, reservedProviderIds);
  const entry = loaded.providers[0];
  if (!entry) {
    process.stderr.write(`Provider not added: ${loaded.diagnostics.map(d => d.message).join('; ')}\n`);
    throw new FutrynError('INVALID_INPUT');
  }
  output(app, app.addHostProvider(entry), !!options.json);
}

export async function handleProvidersCommand(
  app: Application,
  action: string | undefined,
  argument: string | undefined,
  options: CliOptions,
  signal: AbortSignal,
  account: () => Account,
): Promise<void> {
  if (action === 'list') {
    output(
      app,
      {
        configured: app.registry.list(),
        availablePresets: providerPresets.map(p => ({...p, liveVerified: false})),
        hostConfig: {path: app.hostConfig.path, problems: app.hostConfigDiagnostics()},
        customGateway: `Gateways such as 9Router: providers add <id> --url <base-url> --header Name=Value; see ${app.hostConfig.path}.`,
      },
      !!options.json,
    );
    return;
  }
  if (action === 'add') return handleProvidersAdd(app, argument, options);
  if (action === 'show') return output(app, app.registry.get(argument ?? fail()), !!options.json);
  if (action === 'remove') {
    app.removeProvider(argument ?? fail());
    return output(app, 'Provider removed.');
  }
  if (action === 'test') {
    return output(
      app,
      await progress('Testing connection', () => check(app, account(), signal, !!options.generate)),
      !!options.json,
    );
  }
  fail();
}
