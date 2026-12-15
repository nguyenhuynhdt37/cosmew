export const MAX_LINE_BYTES = 8 * 1024 * 1024;
export const MAX_ACTIVE_REQUESTS = 64;

export type RpcId = string | number | null;
export type ObjectValue = Record<string, unknown>;

export const object = (value: unknown): ObjectValue | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as ObjectValue) : undefined;

export const requestKey = (id: string | number): string => (typeof id === 'number' ? `n:${id}` : `s:${id}`);

export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export const invalidParams = (message = 'Invalid params'): RpcError => new RpcError(-32602, message);
