import {z} from 'zod';
import {FutrynError, type ToolDescriptor} from '@cosmew/contracts';
import type {ToolDispatcherOptions, ToolOutput} from '../../context/types';
import type {ToolHandler} from '../types';

const inputSchema = z.strictObject({
  query: z.string().trim().min(1).max(4000),
  numResults: z.number().int().min(1).max(10).optional(),
});
export const webSearchDescriptor: ToolDescriptor = {
  name: 'web_search',
  capability: 'network.search',
  parallel: true,
  description: 'Public web search (8 results). Untrusted data.',
  inputSchema: {
    type: 'object',
    properties: {query: {type: 'string'}, numResults: {type: 'integer', minimum: 1, maximum: 10}},
    required: ['query'],
    additionalProperties: false,
  },
};
function formatWebSearchError(error: unknown): string {
  if (error instanceof FutrynError) {
    if (error.code === 'TIMEOUT') return 'Web search timed out.';
    if (error.code === 'AUTH') {
      return 'Web search authentication failed (invalid or missing API key). Configure a key via /search, /config, or EXA_API_KEY / TAVILY_API_KEY / FIRECRAWL_API_KEY / PARALLEL_API_KEY.';
    }
    if (error.code === 'RATE_LIMIT') {
      return 'Web search reached the provider rate limit or quota. Configure an API key or switch providers via /search or /config.';
    }
  }
  return 'Web search failed or reached the provider limit. Check connectivity or configure a key via /search, /config, or EXA_API_KEY, TAVILY_API_KEY, FIRECRAWL_API_KEY or PARALLEL_API_KEY.';
}

export function webSearchHandler(options: ToolDispatcherOptions): ToolHandler {
  return {
    descriptor: webSearchDescriptor,
    available: () => !!options.web?.search,
    prepare(input) {
      const parsed = inputSchema.safeParse(input);
      if (!parsed.success)
        return {
          status: 'error',
          code: 'INVALID_INPUT',
          content: 'Expected {query: non-empty text, numResults?: integer 1-10}.',
        };
      const rawEndpoint = options.web?.searchEndpoint;
      const target = (typeof rawEndpoint === 'function' ? rawEndpoint() : rawEndpoint) ?? 'https://mcp.exa.ai/mcp';
      return {
        kind: 'web-search',
        target,
        query: parsed.data.query,
        async execute(signal): Promise<ToolOutput> {
          try {
            signal?.throwIfAborted();
            const content = await options.web!.search!(parsed.data.query, parsed.data.numResults ?? 8, signal);
            signal?.throwIfAborted();
            return {status: 'ok', content};
          } catch (error) {
            if (signal?.aborted) throw new FutrynError('CANCELLED');
            return {
              status: 'error',
              code: error instanceof FutrynError ? error.code : 'TRANSPORT',
              content: formatWebSearchError(error),
            };
          }
        },
      };
    },
  };
}
