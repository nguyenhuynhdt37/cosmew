import {resolve} from 'node:path';
import {FutrynError, isCodingModel, type Account, type ModelInfo} from '@cosmew/contracts';
import {fetchModelsDev} from '@cosmew/security';
import type {Application} from '../bootstrap/startup';
import {ask} from '../shared/input';
import {handleImageModelsCommand} from './image-models';
import {handleVoiceModelsCommand} from './voice-models';
import {check, fail, output, progress, str, type CliOptions} from './main-options';

const VALID_CAPABILITIES = new Set(['text', 'tools', 'streaming', 'vision', 'reasoning']);

export async function handleModelsCommand(
  app: Application,
  action: string | undefined,
  argument: string | undefined,
  options: CliOptions,
  signal: AbortSignal,
  account: () => Account,
  extraArgs: readonly string[] = [],
): Promise<void> {
  if (action === 'image') {
    handleImageModelsCommand(app, argument, extraArgs, options);
    return;
  }
  if (action === 'voice') {
    await handleVoiceModelsCommand(app, argument, extraArgs, options, signal);
    return;
  }
  const a = account();
  const catalog = app.catalog(a);
  if (action === 'add') {
    output(app, catalog.manual(argument ?? str(options, 'model') ?? fail()), !!options.json);
    return;
  }
  if (action === 'sync-metadata') {
    if (options.offline) throw new FutrynError('INVALID_INPUT');
    const metadata = await progress('Fetching advisory metadata', () => fetchModelsDev(signal));
    catalog.enrichModelsDev(metadata);
    output(app, 'Advisory metadata updated; model capabilities remain unverified.');
    return;
  }

  const result = options.offline
    ? {models: catalog.cached(), stale: true, warning: 'Offline cache; availability unverified.'}
    : await progress('Discovering models', () => app.discoverModels(a, signal));
  let models = action === 'search' ? catalog.search(argument ?? '', result.models) : result.models;
  if (!options.all && action !== 'info') {
    const state = app.settings.read();
    const selected = (options.project ? state.projects[resolve('.')] : undefined) ?? state.selection;
    models = models.filter(m => isCodingModel(m, selected?.accountId === a.id ? selected.modelId : undefined));
  }
  const capability = str(options, 'capability');
  if (capability) {
    if (!VALID_CAPABILITIES.has(capability)) fail();
    models = models.filter(m => m.capabilities[capability as keyof ModelInfo['capabilities']] === 'supported');
  }

  if (action === 'list' || action === 'search') {
    output(app, {...result, models}, !!options.json);
  } else if (action === 'info' || action === 'select') {
    const id = argument ?? str(options, 'model') ?? (process.stdin.isTTY ? await ask('Model ID') : fail());
    const model = models.find(m => m.id === id);
    if (!model) throw new FutrynError('NOT_FOUND');
    output(
      app,
      action === 'select' ? app.router.select(a, model, options.project ? resolve('.') : undefined) : model,
      !!options.json,
    );
  } else {
    fail();
  }
}

export async function handleModelDoctorCommand(
  app: Application,
  options: CliOptions,
  signal: AbortSignal,
  account: () => Account,
): Promise<void> {
  const a = account();
  const selected = app.settings.read().selection;
  const provider = app.registry.get(a.providerId);
  output(
    app,
    {
      selected,
      account: a.alias,
      protocol: provider.protocol,
      check: await progress('Diagnosing connection', () => check(app, a, signal, !!options.generate)),
      fallback: 'disabled',
      tools: 'disabled',
      subscriptionAuth: provider.auth === 'oauth' ? 'oauth' : 'api-key',
    },
    !!options.json,
  );
}
