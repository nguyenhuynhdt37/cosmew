import {FutrynError, type McpImportCandidate, type McpManagedValue} from '@cosmew/contracts';
import {
  hasMcpHostReference,
  mcpKeyringId,
  mcpValueLooksSecret,
  mcpValueNeedsInput,
  mcpValueNeedsVault,
  MCP_IMPORT_PREFIX,
  MCP_KEYRING_PREFIX,
} from '@cosmew/mcp';
import type {FileMcpAuthStore} from '@cosmew/persistence';
import {mcpImportIdentity} from '../import';

type Field = 'env' | 'headers';
type ValueRecord = {value: string; expand: boolean};
type PreviewValue = ValueRecord & {server: string; field: Field; key: string; target: string};
type Preview = {
  values: Map<string, PreviewValue>;
  expiration: ReturnType<typeof setTimeout>;
};

export function mcpEntries(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function mcpValueView(values: Record<string, string>, redact: (text: string) => string): McpManagedValue[] {
  return Object.entries(values).map(([key, value]) => {
    if (value.startsWith(MCP_KEYRING_PREFIX)) return {key, kind: mcpKeyringId(value) ? 'keyring' : 'missing'};
    if (value.startsWith(MCP_IMPORT_PREFIX) || mcpValueNeedsInput(value, key)) return {key, kind: 'missing'};
    if (hasMcpHostReference(value)) {
      // Chỉ lộ tên biến. Phần chuỗi hằng, giá trị mặc định và giá trị đã phân giải giữ lại phía host.
      const names = [
        ...new Set([...value.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^{}]*))?\}/g)].map(match => match[1])),
      ];
      return {key, kind: 'host-env', value: names.map(name => '${' + redact(name!) + '}').join(' ')};
    }
    return {key, kind: 'plain', ...(!mcpValueLooksSecret(key, value) ? {value: redact(value)} : {})};
  });
}

function detectedSecrets(values: Record<string, string>): Set<string> {
  return new Set(
    Object.entries(values)
      .filter(([key, value]) => mcpValueNeedsVault(key, value))
      .map(([, value]) => value),
  );
}

function validateSecretOverrides(requested: Record<string, string>, secrets: Record<string, string> | undefined): void {
  if (secrets !== undefined && mcpEntries(secrets) !== secrets) throw new FutrynError('INVALID_INPUT');
  for (const [key, value] of Object.entries(secrets ?? {})) {
    if (
      !Object.hasOwn(requested, key) ||
      typeof value !== 'string' ||
      !value.trim() ||
      value.length > 4096 ||
      /[\r\n\0]/.test(value)
    ) {
      throw new FutrynError('INVALID_INPUT');
    }
  }
}

function transformPreviewCandidate(
  candidate: McpImportCandidate,
  values: Map<string, PreviewValue>,
): McpImportCandidate {
  const {config, name} = candidate;
  const target = mcpImportIdentity(config);
  const field = config.transport === 'http' ? 'headers' : 'env';
  const needsValue = new Set(candidate.needsValue);
  const secretKeys = new Set(candidate.secretKeys);
  const entries = config.transport === 'http' ? (config.headers ?? {}) : (config.env ?? {});
  const sensitive = detectedSecrets(entries);
  const transformed = Object.fromEntries(
    Object.entries(entries).map(([key, value]) => {
      if (
        mcpValueNeedsInput(value, key) ||
        value.startsWith(MCP_IMPORT_PREFIX) ||
        value.startsWith(MCP_KEYRING_PREFIX)
      ) {
        needsValue.add(key);
        return [key, ''];
      }
      if (!sensitive.has(value)) return [key, value];
      secretKeys.add(key);
      const reference = MCP_IMPORT_PREFIX + crypto.randomUUID();
      values.set(reference, {server: name, key, field, target, value, expand: hasMcpHostReference(value)});
      return [key, reference];
    }),
  );
  return {
    ...candidate,
    needsValue: [...needsValue],
    secretKeys: [...secretKeys],
    config: {...config, [field]: transformed},
  };
}

export class McpConfigValues {
  private readonly previews = new Map<'parse' | 'import-scan', Preview>();

  constructor(
    private readonly store: FileMcpAuthStore,
    private readonly register: (secret: string) => void,
  ) {}

  preview(kind: 'parse' | 'import-scan'): (candidate: McpImportCandidate) => McpImportCandidate {
    const previous = this.previews.get(kind);
    if (previous) clearTimeout(previous.expiration);
    const values = new Map<string, PreviewValue>();
    const expiration = setTimeout(() => this.previews.delete(kind), 10 * 60_000);
    expiration.unref();
    this.previews.set(kind, {values, expiration});
    return candidate => transformPreviewCandidate(candidate, values);
  }

  private resolveValueRecord(params: {
    name: string;
    field: Field;
    target: string;
    key: string;
    value: string;
    existing: Record<string, unknown>;
    secrets: Record<string, string> | undefined;
    sensitive: ReadonlySet<string>;
    result: Record<string, string>;
    usedPreviews: [Preview, string][];
    previewOriginName?: string;
  }): ValueRecord | undefined {
    const {name, field, target, key, value, existing, secrets, sensitive, result, usedPreviews, previewOriginName} =
      params;
    if (secrets && Object.hasOwn(secrets, key)) return {value: secrets[key]!, expand: false};
    if (value.startsWith(MCP_KEYRING_PREFIX)) {
      if (value !== existing[key] || !mcpKeyringId(value)) throw new FutrynError('INVALID_INPUT');
      return undefined;
    }
    if (value.startsWith(MCP_IMPORT_PREFIX)) {
      const preview = [...this.previews.values()].find(item => item.values.has(value));
      const pending = preview?.values.get(value);
      const expectedServer = previewOriginName ?? name;
      if (
        !preview ||
        !pending ||
        pending.server !== expectedServer ||
        pending.field !== field ||
        pending.key !== key ||
        pending.target !== target
      ) {
        const error = new FutrynError('INVALID_INPUT');
        error.message = 'The MCP preview expired or changed. Parse or scan again before saving.';
        throw error;
      }
      usedPreviews.push([preview, value]);
      return pending;
    }
    if (mcpValueNeedsInput(value, key)) {
      result[key] = '';
      return undefined;
    }
    return sensitive.has(value) ? {value, expand: hasMcpHostReference(value)} : undefined;
  }

  private async writeSecretToKeyring(name: string, field: Field, key: string, record: ValueRecord): Promise<string> {
    this.register(record.value);
    try {
      return await this.store.writeServerValue(name, field, key, record.value, record.expand);
    } catch {
      const error = new FutrynError('STORAGE');
      error.message =
        'Could not save the MCP secret in the OS keyring. Use a ${VAR} host environment reference if the keyring is unavailable.';
      throw error;
    }
  }

  /** Chuẩn bị sẵn các tham chiếu bất biến mới trước khi xuất bản. Xóa chúng nếu bước CAS cấu hình thất bại. */
  async publish(
    name: string,
    field: Field,
    target: string,
    requested: Record<string, string>,
    previous: Record<string, unknown> | undefined,
    secrets: Record<string, string> | undefined,
    commit: (entries: Record<string, string>) => void,
    previewOriginName?: string,
  ): Promise<void> {
    const existing = mcpEntries(previous?.[field]);
    validateSecretOverrides(requested, secrets);
    const sensitive = detectedSecrets(requested);
    for (const value of Object.values(secrets ?? {})) sensitive.add(value);
    const result = {...requested};
    const fresh: [string, string][] = [];
    const usedPreviews: [Preview, string][] = [];
    try {
      for (const [key, value] of Object.entries(requested)) {
        const record = this.resolveValueRecord({
          name,
          field,
          target,
          key,
          value,
          existing,
          secrets,
          sensitive,
          result,
          usedPreviews,
          previewOriginName,
        });
        if (!record) continue;
        const id = await this.writeSecretToKeyring(name, field, key, record);
        fresh.push([key, id]);
        result[key] = MCP_KEYRING_PREFIX + id;
      }
      commit(result);
    } catch (error) {
      await Promise.allSettled(fresh.map(([key, id]) => this.store.deleteServerValue(name, field, key, id)));
      throw error;
    }
    for (const [preview, value] of usedPreviews) preview.values.delete(value);
    await this.cleanup(name, previous, {[field]: result});
  }

  async cleanup(name: string, previous: Record<string, unknown> | undefined, next?: Record<string, unknown>) {
    const removals: Promise<void>[] = [];
    for (const field of ['env', 'headers'] as const) {
      const retained = mcpEntries(next?.[field]);
      for (const [key, value] of Object.entries(mcpEntries(previous?.[field]))) {
        if (typeof value !== 'string' || value === retained[key]) continue;
        const id = mcpKeyringId(value);
        if (id) removals.push(this.store.deleteServerValue(name, field, key, id));
      }
    }
    if ((await Promise.allSettled(removals)).some(result => result.status === 'rejected')) {
      const error = new FutrynError('STORAGE');
      error.message = 'MCP configuration was saved, but the keyring could not delete an old secret.';
      throw error;
    }
  }
}
