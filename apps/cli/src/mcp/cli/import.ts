import {
  FutrynError,
  type McpImportCandidate,
  type McpManagementAction,
  type McpManagementResult,
} from '@cosmew/contracts';
import {MAX_MCP_SNIPPET_BYTES, mcpValueLooksSecret} from '@cosmew/mcp';
import {isSensitiveConfigKey} from '@cosmew/security';
import {ask} from '../../shared/input';
import {mcpImportIdentity} from '../import';

type Perform = (action: McpManagementAction) => Promise<McpManagementResult>;
type ImportRow = {name: string; source: string; runs: string; needsValue: string[]};

async function readRawTtySnippet(input: NodeJS.ReadStream): Promise<string> {
  process.stderr.write('Paste the snippet (hidden). Press Ctrl+D when finished or Ctrl+C to cancel.\n');
  const wasRaw = input.isRaw;
  input.setRawMode(true);
  input.setEncoding('utf8');
  try {
    return await new Promise<string>((resolve, reject) => {
      let value = '';
      let bytes = 0;
      const finish = (error?: FutrynError) => {
        input.removeListener('data', onData);
        input.removeListener('close', onClose);
        input.removeListener('end', onClose);
        if (error) reject(error);
        else resolve(value);
      };
      const onClose = () => finish(new FutrynError('CANCELLED'));
      const onData = (data: string) => {
        const end = data.search(/[\x03\x04]/);
        const chunk = end < 0 ? data : data.slice(0, end);
        bytes += Buffer.byteLength(chunk);
        if (bytes > MAX_MCP_SNIPPET_BYTES) finish(new FutrynError('BUDGET'));
        else {
          value += chunk;
          if (end >= 0) finish(data[end] === '\x03' ? new FutrynError('CANCELLED') : undefined);
        }
      };
      input.on('data', onData);
      input.on('close', onClose);
      input.on('end', onClose);
      input.resume();
    });
  } finally {
    if (!input.destroyed) input.setRawMode(wasRaw);
    input.pause();
  }
}

export async function readMcpSnippetStdin(): Promise<string> {
  const input = process.stdin;
  if (input.isTTY) return readRawTtySnippet(input);
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const data of input) {
    const chunk = Buffer.from(data);
    bytes += chunk.length;
    if (bytes > MAX_MCP_SNIPPET_BYTES) throw new FutrynError('BUDGET');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function describeCandidate(candidate: McpImportCandidate): ImportRow {
  const {config} = candidate;
  if (config.transport === 'http') {
    const endpoint = new URL(config.url);
    return {
      name: candidate.name,
      source: candidate.origin ?? 'stdin',
      runs: endpoint.origin + endpoint.pathname,
      needsValue: candidate.needsValue,
    };
  }
  let hide = false;
  const args = (config.args ?? []).map(arg => {
    const previous = hide;
    hide = /^--[^=]+$/.test(arg) && isSensitiveConfigKey(arg);
    const assignment = /^(-*[\w-]+)=(.+)$/.exec(arg);
    if (
      previous ||
      (assignment && isSensitiveConfigKey(assignment[1]!)) ||
      mcpValueLooksSecret('', assignment?.[2] ?? arg)
    ) {
      return '[REDACTED]';
    }
    return JSON.stringify(arg);
  });
  return {
    name: candidate.name,
    source: candidate.origin ?? 'stdin',
    runs: [config.command, ...args].join(' '),
    needsValue: candidate.needsValue,
  };
}

function deduplicateCandidates(result: McpManagementResult, sourceFilter: string | undefined, fromStdin: boolean) {
  const sources = result.importSources?.filter(source => !sourceFilter || source.id === sourceFilter) ?? [];
  const allCandidates =
    result.candidates ?? sources.flatMap(source => source.candidates.filter(item => !item.alreadyConfigured));
  const problems =
    result.problems ?? sources.flatMap(source => source.problems.map(problem => `${source.path}: ${problem}`));
  const identities = new Set<string>();
  const names = new Set(result.snapshot.servers.map(server => server.name));
  const candidates = allCandidates.filter(candidate => {
    const identity = mcpImportIdentity(candidate.config);
    if (names.has(candidate.name) || (!fromStdin && identities.has(identity))) return false;
    names.add(candidate.name);
    identities.add(identity);
    return true;
  });
  return {candidates, problems};
}

export async function runMcpImport(
  perform: Perform,
  options: {source?: string; all?: boolean; yes?: boolean; stdin: boolean},
  report: (line: string) => void,
) {
  const result = await perform(
    options.stdin ? {type: 'parse', text: await readMcpSnippetStdin()} : {type: 'import-scan'},
  );
  const {candidates, problems} = deduplicateCandidates(result, options.source, options.stdin);
  const preview = candidates.map(describeCandidate);
  const imported: string[] = [];
  const failures: {name: string; problem: string}[] = [];
  const output = {preview, problems, imported, failures};
  if (!candidates.length || (!process.stdin.isTTY && !options.yes)) return output;

  if (!options.yes) {
    for (const {name, source, runs, needsValue} of preview)
      report(`${name} (${source})  ${runs}${needsValue.length ? `  [needs ${needsValue.join(', ')}]` : ''}`);
    for (const problem of problems) report(problem);
  }
  const bulk = options.yes || options.all || candidates.length === 1;
  if (bulk && !options.yes && !/^y(?:es)?$/i.test(await ask(`Add ${candidates.length} MCP server(s)?`, 'y/N'))) {
    return output;
  }
  for (const {name, config} of candidates) {
    if (!bulk && !/^y(?:es)?$/i.test(await ask(`Add ${name}?`, 'y/N'))) continue;
    try {
      await perform({type: 'add', name, config});
      imported.push(name);
    } catch (error) {
      if (error instanceof FutrynError && error.code === 'CANCELLED') throw error;
      failures.push({name, problem: error instanceof Error ? error.message : 'MCP server could not be added.'});
    }
  }
  return output;
}
