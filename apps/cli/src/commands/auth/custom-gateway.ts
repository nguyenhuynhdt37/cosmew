import {
  FutrynError,
  isCodingModel,
  modelIdSchema,
  providerSchema,
  type Account,
  type ModelInfo,
  type Provider,
} from '@cosmew/contracts';
import {formatTokenCount} from '@cosmew/models';
import type {QuickConnectProviderInput} from '@cosmew/sdk';
import {validateEndpoint} from '@cosmew/security';
import type {Application} from '../../bootstrap/startup';
import type {ChatInput} from '../../shared/input';

export type WizardPrint = (text: string) => void;

const PROTOCOL_CHOICES = [
  {id: 'responses', name: 'OpenAI Responses'},
  {id: 'chat', name: 'OpenAI Chat Completions'},
  {id: 'anthropic', name: 'Anthropic Messages'},
  {id: 'gemini', name: 'Google Gemini'},
  {id: 'azure', name: 'Azure OpenAI / AI Foundry'},
  {id: 'bedrock', name: 'AWS Bedrock (Converse)'},
  {id: 'vertex', name: 'Google Vertex AI (Gemini)'},
  {id: 'vertex-anthropic', name: 'Google Vertex AI (Claude)'},
];

const CATALOG_BY_PROTOCOL: Record<string, string> = {
  anthropic: 'anthropic',
  gemini: 'gemini',
  bedrock: 'bedrock',
};

export async function chooseWizardOption(
  input: ChatInput,
  print: WizardPrint,
  label: string,
  choices: {id: string; name: string; aliases?: string[]}[],
  fallback?: string,
): Promise<string> {
  let visible = choices;
  while (true) {
    visible.slice(0, 20).forEach((choice, index) => print(`  ${index + 1}. ${choice.name}`));
    if (visible.length > 20) print(`Hiển thị 20/${visible.length}. Nhập từ khóa để lọc hoặc ID đầy đủ.`);
    const answer = await input.ask(label, fallback);
    const choice =
      choices.find(c => c.id === answer || c.aliases?.includes(answer)) ??
      (/^\d+$/.test(answer) ? visible.slice(0, 20)[Number(answer) - 1] : undefined);
    if (choice) return choice.id;
    const filtered = choices.filter(c => (c.id + ' ' + c.name).toLowerCase().includes(answer.toLowerCase()));
    if (!answer || !filtered.length) throw new FutrynError('INVALID_INPUT');
    visible = filtered;
    fallback = undefined;
  }
}

export async function chooseGatewayModel(
  input: ChatInput,
  print: WizardPrint,
  catalog: readonly ModelInfo[],
): Promise<string> {
  const models = catalog.filter(model => isCodingModel(model));
  const manual = '!manual';
  if (models.length) {
    const selected = await chooseWizardOption(
      input,
      print,
      'Chọn model',
      [
        ...models.map(model => {
          const context = model.contextLimit ? `${formatTokenCount(model.contextLimit)} ctx` : 'chưa rõ context';
          const output = model.outputLimit ? ` · ${formatTokenCount(model.outputLimit)} out` : '';
          return {id: model.id, name: `${model.id} · ${context}${output}`};
        }),
        {id: manual, aliases: ['manual'], name: 'Nhập Model ID (manual)'},
      ],
      models[0]!.id,
    );
    if (selected !== manual) return selected;
  }
  const model = modelIdSchema.safeParse(await input.ask('Model ID từ gateway'));
  if (!model.success) throw new FutrynError('INVALID_INPUT');
  return model.data;
}

export async function connectQuickGateway(
  app: Application,
  input: ChatInput,
  print: WizardPrint,
  firstInput: string,
  signal: AbortSignal,
  project?: string,
): Promise<Account> {
  const client = app.createCosmewClient(project);
  const options: QuickConnectProviderInput = {
    project,
    chooseModel: models => chooseGatewayModel(input, print, models),
  };
  if (firstInput.includes('|')) options.raw = firstInput;
  else {
    options.baseURL = validateEndpoint(firstInput);
    options.apiKey = process.stdin.isTTY
      ? await input.secret({allowEmpty: true, label: 'API key (ẩn; Enter nếu không cần)'})
      : await input.ask('API key (Enter nếu không cần)', '');
  }
  const result = await client.quickConnectProvider(options, signal);
  print(result.summary);
  return result.account;
}

export async function promptAdvancedCustomProvider(
  app: Application,
  input: ChatInput,
  print: WizardPrint,
  customId: string,
): Promise<Provider> {
  if (app.registry.list().some(p => p.id === customId)) throw new FutrynError('INVALID_INPUT');
  const baseURL = validateEndpoint(await input.ask('Base URL (thường kết thúc bằng /v1)'));
  const protocol = await chooseWizardOption(input, print, 'Protocol', PROTOCOL_CHOICES, 'responses');
  const isVertex = protocol === 'vertex' || protocol === 'vertex-anthropic';
  const auth = await chooseWizardOption(
    input,
    print,
    'Xác thực',
    [
      {id: 'api-key', name: 'API key'},
      ...(protocol === 'bedrock' ? [{id: 'aws-sigv4', name: 'AWS Credentials (IAM / SigV4)'}] : []),
      ...(isVertex ? [{id: 'google-adc', name: 'Google Cloud ADC / Service Account'}] : []),
      {id: 'none', name: 'Không cần key (local/public)'},
    ],
    protocol === 'bedrock' ? 'aws-sigv4' : isVertex ? 'google-adc' : 'api-key',
  );
  const discover = await input.ask('Gateway có API liệt kê models? (y/n)', 'n');
  if (!['y', 'n'].includes(discover.toLowerCase())) throw new FutrynError('INVALID_INPUT');
  const catalog = discover.toLowerCase() === 'y' ? (CATALOG_BY_PROTOCOL[protocol] ?? 'openai') : 'manual';
  return app.registry.add(
    providerSchema.parse({id: customId, name: customId, baseURL, protocol, auth, catalog, metadataVersion: 1}),
  );
}
