const INVALID_COMMAND = 'Enter one command with literal arguments and no shell operators.';

function tokenize(line: string): string[] {
  if (/[\r\n\0]/.test(line)) throw new Error(INVALID_COMMAND);
  const words: string[] = [];
  let word = '';
  let active = false;
  let quote = '';
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!;
    if (char === '\\' && quote !== "'") {
      const next = line[++index];
      if (next === undefined) throw new Error(INVALID_COMMAND);
      if (quote === '"' && !/["\\$`]/.test(next)) word += '\\';
      word += next;
    } else if (quote) {
      if (char === quote) quote = '';
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (/\s/.test(char)) {
      if (active) words.push(word);
      word = '';
      active = false;
      continue;
    } else {
      if (/[|;&><()`]/.test(char)) throw new Error(INVALID_COMMAND);
      word += char;
    }
    active = true;
  }
  if (quote) throw new Error(INVALID_COMMAND);
  if (active) words.push(word);
  return words;
}

function assignment(token: string | undefined): [string, string] {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(token ?? '');
  if (!match) throw new Error('Expected an environment assignment in KEY=VALUE form.');
  return [match[1]!, match[2]!];
}

export function parseMcpCommand(line: string): {name?: string; entry: Record<string, unknown>} {
  const words = tokenize(line);
  const env: [string, string][] = [];
  const headers: [string, string][] = [];
  let end = 0;
  while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[end] ?? '')) env.push(assignment(words[end++]));
  const tool = words[end];
  if (!tool) throw new Error(INVALID_COMMAND);
  let name: string | undefined;
  let transport: string | undefined;
  let explicitUrl: string | undefined;
  if (['claude', 'codex', 'cosmew', 'gemini'].includes(tool) && words[end + 1] === 'mcp' && words[end + 2] === 'add') {
    end += 3;
    while (end < words.length) {
      const word = words[end++]!;
      if (word === '--') break;
      if (tool === 'gemini' && name) {
        end--;
        break;
      }
      if (!word.startsWith('-')) {
        if (name) {
          if (transport || explicitUrl) {
            end--;
            break;
          }
          throw new Error('Use -- before the server executable and its arguments.');
        }
        name = word;
        continue;
      }
      const arg = words[end++];
      if (arg === undefined) throw new Error('A wrapper option is missing its value.');
      if (tool === 'claude' && (word === '--transport' || word === '-t') && ['stdio', 'http', 'sse'].includes(arg))
        transport = arg;
      else if (tool === 'claude' && (word === '--scope' || word === '-s')) continue;
      else if ((tool === 'claude' || tool === 'codex') && (word === '--env' || word === '-e'))
        env.push(assignment(arg));
      else if (tool === 'claude' && word === '--header') {
        const colon = arg.indexOf(':');
        if (colon < 1) throw new Error('Expected an HTTP header in "Name: Value" form.');
        headers.push([arg.slice(0, colon).trim(), arg.slice(colon + 1).trim()]);
      } else if (tool === 'cosmew' && word === '--url') explicitUrl = arg;
      else throw new Error('An MCP wrapper option was not recognized.');
    }
    if (!name) throw new Error('The MCP wrapper needs a server name.');
  }
  const [command, ...args] = words.slice(end);
  if (explicitUrl !== undefined || transport === 'http' || transport === 'sse') {
    if (env.length || args.length || (explicitUrl !== undefined && command !== undefined))
      throw new Error('An HTTP server needs one URL and may include headers.');
    return {name, entry: {url: explicitUrl ?? command, type: transport, headers: Object.fromEntries(headers)}};
  }
  if (!command || headers.length) throw new Error(INVALID_COMMAND);
  return {name, entry: {command, args, env: Object.fromEntries(env)}};
}
