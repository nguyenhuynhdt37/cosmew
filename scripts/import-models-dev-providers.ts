import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {envNameSchema, idSchema, type Provider} from '@cosmew/contracts';
import {format, resolveConfig} from 'prettier';
import {providerPresets, reservedProviderIds} from '../packages/models/src/catalog/provider-presets';

const SOURCE_URL = 'https://models.dev/api.json';
const GENERATOR = 'bun scripts/import-models-dev-providers.ts <path-to-api.json>';
const protocols = new Map<string, Provider['protocol']>([
  ['@ai-sdk/openai-compatible', 'chat'],
  ['@ai-sdk/openai', 'responses'],
  ['@ai-sdk/anthropic', 'anthropic'],
]);
const excludedIds = new Set([...providerPresets.map(provider => provider.id), ...reservedProviderIds]);
const unsafeText = /[\p{C}\p{Zl}\p{Zp}]/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function httpsURL(value: unknown, base: boolean): string | undefined {
  if (typeof value !== 'string' || value.length > 2048 || unsafeText.test(value) || /[\s\\{}]/.test(value))
    return undefined;
  const authority = /^https:\/\/([^/?#]+)/i.exec(value)?.[1];
  if (!authority || authority.includes('@') || (base && /[?#]/.test(value))) return undefined;
  const url = URL.parse(value);
  if (!url || url.href.length > 2048) return undefined;
  return base ? url.href.replace(/\/+$/, '') : url.href;
}

export function importModelsDevProviders(data: unknown) {
  if (!isRecord(data)) throw new Error('Expected a models.dev provider object');
  const skipped = {collision: 0, invalidId: 0, invalidName: 0, unsupportedNpm: 0, missingAPI: 0, invalidAPI: 0};
  const providers = [];
  for (const id of Object.keys(data).sort()) {
    const raw = data[id];
    if (excludedIds.has(id)) {
      skipped.collision++;
      continue;
    }
    if (!isRecord(raw) || !idSchema.safeParse(id).success || unsafeText.test(id) || raw.id !== id) {
      skipped.invalidId++;
      continue;
    }
    if (typeof raw.name !== 'string' || !raw.name.trim() || raw.name.length > 100 || unsafeText.test(raw.name)) {
      skipped.invalidName++;
      continue;
    }
    const protocol = typeof raw.npm === 'string' ? protocols.get(raw.npm) : undefined;
    if (!protocol) {
      skipped.unsupportedNpm++;
      continue;
    }
    if (raw.api === undefined) {
      skipped.missingAPI++;
      continue;
    }
    const baseURL = httpsURL(raw.api, true);
    if (!baseURL) {
      skipped.invalidAPI++;
      continue;
    }
    const env = Array.isArray(raw.env)
      ? [...new Set(raw.env.filter((value: unknown): value is string => envNameSchema.safeParse(value).success))]
      : [];
    const doc = httpsURL(raw.doc, false);
    providers.push({
      id,
      name: raw.name.trim(),
      baseURL,
      protocol,
      env,
      ...(doc ? {doc} : {}),
      modelCount: isRecord(raw.models) ? Object.keys(raw.models).length : 0,
    });
  }
  return {providers, skipped};
}

async function main() {
  const [path, accessed = new Date().toISOString().slice(0, 10)] = process.argv.slice(2);
  if (!path || !/^\d{4}-\d{2}-\d{2}$/.test(accessed)) throw new Error(`Usage: ${GENERATOR} [YYYY-MM-DD]`);
  const input = readFileSync(path);
  const {providers, skipped} = importModelsDevProviders(JSON.parse(input.toString('utf8')));
  const sha256 = createHash('sha256').update(input).digest('hex');
  const output = new URL('../packages/models/src/models-dev-providers.ts', import.meta.url);
  const source = `// Generated from ${SOURCE_URL} (accessed ${accessed}). Do not edit.
// Source SHA-256: ${sha256}
// Generator: ${GENERATOR} ${accessed}
import type {Provider} from '@cosmew/contracts';

export const modelsDevProviders: readonly {
  id: string;
  name: string;
  baseURL: string;
  protocol: Provider['protocol'];
  env: readonly string[];
  doc?: string;
  modelCount: number;
}[] = ${JSON.stringify(providers, null, 2)};
`;
  const config = await resolveConfig(output.pathname);
  writeFileSync(output, await format(source, {...config, parser: 'typescript'}));
  console.log(JSON.stringify({included: providers.length, skipped}, null, 2));
}

if (import.meta.main) await main();
