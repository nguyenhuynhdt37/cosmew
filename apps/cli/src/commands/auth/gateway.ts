import type {ModelInfo} from '@cosmew/contracts';
import {terminalText} from '@cosmew/security';
import {resolve} from 'node:path';
import type {Application} from '../../bootstrap/startup';
import {ChatInput, readSecretStdin, secretInput} from '../../shared/input';
import {output, progress, str, type CliOptions} from '../main-options';

async function resolveGatewayApiKey(trimmed: string, options: CliOptions): Promise<string | undefined> {
  if (trimmed.includes('|') || options['no-auth']) return undefined;
  if (options['key-stdin']) return readSecretStdin();
  return process.stdin.isTTY ? secretInput('API key (Enter to skip if no auth)') : undefined;
}

export async function loginGatewayUrl(
  app: Application,
  action: string,
  options: CliOptions,
  signal: AbortSignal,
  chooseGatewayModelFn: (
    input: ChatInput,
    print: (text: string) => void,
    catalog: readonly ModelInfo[],
  ) => Promise<string>,
): Promise<void> {
  const trimmed = action.trim();
  if (trimmed.includes('|')) {
    const rawKey = trimmed.split('|')[1]?.trim();
    if (rawKey) app.redactor.register(rawKey);
  }
  const apiKey = await resolveGatewayApiKey(trimmed, options);
  if (apiKey) app.redactor.register(apiKey);
  const client = app.createCosmewClient(resolve('.'));
  const chooseModel =
    process.stdin.isTTY && !options.json && !options['key-stdin']
      ? async (models: readonly ModelInfo[]) => {
          const input = new ChatInput(signal);
          try {
            return await chooseGatewayModelFn(
              input,
              line => {
                process.stderr.write(terminalText(app.redactor.text(line)) + '\n');
              },
              models,
            );
          } finally {
            input.close();
          }
        }
      : undefined;
  const result = await progress('Checking gateway', () =>
    client.quickConnectProvider(
      {
        ...(trimmed.includes('|') ? {raw: trimmed} : {baseURL: trimmed, apiKey, modelId: str(options, 'model')}),
        ...(str(options, 'alias') ? {alias: str(options, 'alias')} : {}),
        ...(options.project ? {project: resolve('.')} : {}),
        chooseModel,
      },
      signal,
    ),
  );
  output(
    app,
    options.json
      ? {
          accountId: result.account.id,
          alias: result.account.alias,
          providerId: result.provider.id,
          protocol: result.protocol,
          catalog: result.catalog,
          modelsCount: result.modelsCount,
          model: result.model.id,
          contextLimit: result.model.contextLimit,
          outputLimit: result.model.outputLimit,
          capabilities: result.model.capabilities,
          reusedProvider: result.reusedProvider,
          summary: result.summary,
        }
      : result.summary,
    !!options.json,
  );
}
