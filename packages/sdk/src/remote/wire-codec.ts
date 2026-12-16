import {CosmewError} from '@cosmew/contracts';
import {deserializeError, serializeError, type SerializedError} from './errors';

export type WireTaggedValue =
  | {__cosmewWire: 'undefined'}
  | {__cosmewWire: 'date'; ms: number}
  | {__cosmewWire: 'map'; entries: [WireValue, WireValue][]}
  | {__cosmewWire: 'set'; values: WireValue[]}
  | {__cosmewWire: 'uint8array'; base64: string}
  | {__cosmewWire: 'bigint'; value: string}
  | {__cosmewWire: 'signal'; signalId: string}
  | {__cosmewWire: 'callback'; callbackId: string}
  | SerializedError;

export type WireValue = null | boolean | number | string | WireTaggedValue | WireValue[] | {[key: string]: WireValue};

export interface WireEncodeHooks {
  onSignal?: (signal: AbortSignal) => string;
  onCallback?: (fn: (...args: unknown[]) => unknown) => string;
}

export interface WireDecodeHooks {
  onSignal?: (signalId: string) => AbortSignal;
  onCallback?: (callbackId: string) => (...args: unknown[]) => Promise<unknown>;
}

function isAbortSignal(value: unknown): value is AbortSignal {
  return (
    typeof value === 'object' &&
    value !== null &&
    'aborted' in value &&
    typeof (value as AbortSignal).addEventListener === 'function' &&
    typeof (value as AbortSignal).removeEventListener === 'function'
  );
}

/**
 * Mã hoá mọi đối số/kết quả SDK thành giá trị truyền tải an toàn cho structured-clone và JSON.
 * Giữ nguyên Date, Map, Set, Uint8Array/Buffer, BigInt, undefined, Error, AbortSignal và callback.
 */
export function encodeWireValue(value: unknown, hooks?: WireEncodeHooks, seen = new WeakSet<object>()): WireValue {
  if (value === undefined) return {__cosmewWire: 'undefined'};
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return {__cosmewWire: 'bigint', value: value.toString()};
  if (typeof value === 'function') {
    if (hooks?.onCallback) {
      return {__cosmewWire: 'callback', callbackId: hooks.onCallback(value as (...args: unknown[]) => unknown)};
    }
    throw new CosmewError('INVALID_INPUT');
  }
  if (typeof value !== 'object') return null;

  if (value instanceof Date) return {__cosmewWire: 'date', ms: value.getTime()};
  if (value instanceof Uint8Array) {
    return {
      __cosmewWire: 'uint8array',
      base64: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64'),
    };
  }
  if (value instanceof Error) return serializeError(value);
  if (isAbortSignal(value)) {
    if (hooks?.onSignal) return {__cosmewWire: 'signal', signalId: hooks.onSignal(value)};
    return {__cosmewWire: 'undefined'};
  }

  if (seen.has(value)) throw new CosmewError('INVALID_INPUT');
  seen.add(value);
  try {
    if (value instanceof Map) {
      const entries: [WireValue, WireValue][] = [];
      for (const [k, v] of value.entries()) {
        entries.push([encodeWireValue(k, hooks, seen), encodeWireValue(v, hooks, seen)]);
      }
      return {__cosmewWire: 'map', entries};
    }
    if (value instanceof Set) {
      const values: WireValue[] = [];
      for (const v of value.values()) values.push(encodeWireValue(v, hooks, seen));
      return {__cosmewWire: 'set', values};
    }
    if (Array.isArray(value)) {
      return value.map(item => encodeWireValue(item, hooks, seen));
    }
    const out: {[key: string]: WireValue} = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      if (typeof v === 'function' && !hooks?.onCallback) continue;
      out[k] = encodeWireValue(v, hooks, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
}

export function decodeWireValue(value: WireValue, hooks?: WireDecodeHooks): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => decodeWireValue(item, hooks));

  if ('__cosmewWire' in value && typeof value.__cosmewWire === 'string') {
    const tagged = value as WireTaggedValue;
    switch (tagged.__cosmewWire) {
      case 'undefined':
        return undefined;
      case 'date':
        return new Date(tagged.ms);
      case 'bigint':
        return BigInt(tagged.value);
      case 'uint8array':
        return new Uint8Array(Buffer.from(tagged.base64, 'base64'));
      case 'map':
        return new Map(tagged.entries.map(([k, v]) => [decodeWireValue(k, hooks), decodeWireValue(v, hooks)]));
      case 'set':
        return new Set(tagged.values.map(v => decodeWireValue(v, hooks)));
      case 'error':
        return deserializeError(tagged);
      case 'signal':
        return hooks?.onSignal ? hooks.onSignal(tagged.signalId) : undefined;
      case 'callback':
        return hooks?.onCallback ? hooks.onCallback(tagged.callbackId) : undefined;
    }
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = decodeWireValue(v, hooks);
  }
  return out;
}
