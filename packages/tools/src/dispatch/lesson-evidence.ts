import {createHash} from 'node:crypto';
import {isAbsolute} from 'node:path';
import type {ToolResult} from '@cosmew/contracts';
import {isSensitiveConfigKey, registerConfigSecrets} from '@cosmew/security';
import type {PreparedTool} from '../handlers/types';

function containsCredential(command: string): boolean {
  const args = command.split(/\s+/);
  if (args.some(arg => (arg.startsWith('-') || arg.includes('=')) && isSensitiveConfigKey(arg.split('=', 1)[0]!)))
    return true;
  let found = false;
  registerConfigSecrets(Object.fromEntries(args.map((arg, index) => [String(index), arg])), () => {
    found = true;
  });
  return found;
}

export const lessonPaths = (paths: readonly string[], redact: (text: string) => string): string[] =>
  paths
    .filter(
      path =>
        path.length <= 1024 &&
        /^[\w./-]+$/.test(path) &&
        !isAbsolute(path) &&
        !path.split('/').includes('..') &&
        redact(path) === path,
    )
    .slice(0, 64);

export function lessonToolTarget(
  tool: string,
  prepared: PreparedTool,
  redact: (text: string) => string,
): NonNullable<ToolResult['lessonEvidence']> | undefined {
  let target: unknown;
  let paths: string[] | undefined;
  let command: string | undefined;
  if (prepared.kind === 'command') {
    target = [prepared.grantCommand ?? prepared.command, prepared.file.absolute, prepared.shell ?? null];
    if (tool === 'exec_command' && !isAbsolute(prepared.file.relative)) command = prepared.command;
  } else if (prepared.kind === 'patch') {
    const targets = prepared.plan.changes.map(change => change.snapshot.identity ?? change.snapshot.path);
    target = [...new Set(targets)].sort();
    paths = lessonPaths(targets, redact);
  } else if ('file' in prepared) {
    target = prepared.file.absolute;
    if (tool === 'read') paths = lessonPaths([prepared.file.relative], redact);
  } else if ('target' in prepared) target = prepared.target;
  else if ('url' in prepared) target = prepared.url;
  else return;
  const identity = createHash('sha256')
    .update(JSON.stringify([tool, target]))
    .digest('hex');
  const safeLabel =
    command &&
    command.length <= 160 &&
    /^[\w./:@%+=, -]+$/.test(command) &&
    !containsCredential(command) &&
    redact(command) === command;
  return {
    identity,
    ...(paths?.length ? {paths} : {}),
    ...(safeLabel ? {command: {key: identity, label: command!}} : {}),
  };
}
