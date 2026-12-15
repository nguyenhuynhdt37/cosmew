export function validMcpServerName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    /^[A-Za-z0-9_-]{1,32}$/.test(name) &&
    !name.includes('__') &&
    !['prototype', 'constructor'].includes(name)
  );
}

export function suggestedServerName(
  endpoint: string,
  existing: readonly string[],
  args: readonly string[] = [],
): string {
  let base: string;
  if (/^https?:\/\//i.test(endpoint)) {
    try {
      base = new URL(endpoint).hostname;
    } catch {
      base = '';
    }
  } else {
    const program =
      endpoint
        .split(/[\\/]/)
        .at(-1)
        ?.replace(/\.(?:exe|cmd)$/i, '') ?? '';
    const pkg = ['npx', 'bunx', 'uvx', 'pnpx'].includes(program)
      ? args.find(arg => !arg.startsWith('-') && /^(?:@[\w.-]+\/)?[\w.-]+(?:@[^\s]+)?$/.test(arg))
      : undefined;
    const scoped = /^(?:@([^/]+)\/)?([^@]+)(?:@.*)?$/.exec(pkg ?? '');
    base = scoped
      ? scoped[2] === 'mcp' && scoped[1]
        ? scoped[1]
        : scoped[2]!.replace(/^(?:server-|mcp-server-|mcp-)/, '')
      : program;
  }
  base = base
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/_{2,}/g, '_')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  if (!validMcpServerName(base)) base = 'mcp-server';
  let name = base;
  let suffix = 2;
  while (existing.includes(name)) {
    const ending = `-${suffix++}`;
    name = base.slice(0, 32 - ending.length) + ending;
  }
  return name;
}
