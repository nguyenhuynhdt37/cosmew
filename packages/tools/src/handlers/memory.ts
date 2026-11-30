import {z} from 'zod';
import {memoryNameSchema, memoryWriteSchema} from '@cosmew/contracts';
import type {ToolDispatcherOptions} from '../context';
import type {ToolHandler} from './types';
const schema = z.discriminatedUnion('action', [
  z.strictObject({action: z.literal('list')}),
  z.strictObject({action: z.literal('read'), name: memoryNameSchema}),
  z.strictObject({action: z.literal('delete'), name: memoryNameSchema}),
  memoryWriteSchema.extend({action: z.literal('write')}),
]);
export function memoryHandler(options: ToolDispatcherOptions): ToolHandler {
  return {
    descriptor: {
      name: 'memory',
      capability: 'agent.state',
      parallel: false,
      description:
        'User-scoped project memories (stale context; verify facts). Honor remember/forget; never store secrets. Unprompted: durable non-code facts only. Actions: list, read/delete(name), write(name slug, description, type, content).',
      inputSchema: {
        type: 'object',
        properties: {
          action: {type: 'string', enum: ['list', 'read', 'write', 'delete']},
          name: {type: 'string'},
          description: {type: 'string'},
          type: {type: 'string', enum: ['user', 'feedback', 'project', 'reference']},
          content: {type: 'string'},
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
    available: () => !!options.memories,
    prepare(input) {
      const parsed = schema.safeParse(input);
      if (!parsed.success)
        return {status: 'error', code: 'INVALID_INPUT', content: 'Invalid memory action, metadata or name.'};
      return {
        ...(parsed.data.action === 'write' || parsed.data.action === 'delete'
          ? {kind: 'state-write' as const, target: `memory ${parsed.data.action} ${parsed.data.name}`}
          : {kind: 'state' as const}),
        execute(signal) {
          signal?.throwIfAborted();
          const data = parsed.data,
            store = options.memories!;
          try {
            if (data.action === 'list') return {status: 'ok', content: JSON.stringify(store.list())};
            if (data.action === 'read') return {status: 'ok', content: store.read(data.name)};
            if (data.action === 'write') {
              const {action: _action, ...entry} = data;
              store.write(entry);
            } else store.delete(data.name);
            return {status: 'ok', content: data.action === 'write' ? 'Memory saved.' : 'Memory deleted.'};
          } catch {
            return {
              status: 'error',
              code: 'INVALID_INPUT',
              content:
                'Memory operation refused: unsafe path, secret-like content, invalid Markdown, size limit or unavailable storage.',
            };
          }
        },
      };
    },
  };
}
