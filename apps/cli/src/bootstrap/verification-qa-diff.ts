import {normalizeVerificationQaPath, type WorkspaceDiffReport} from '@cosmew/contracts';
import {computeWorkspaceGitDiff, refreshWorkspaceGitDiff} from '@cosmew/workspace';
import {fitUtf8Prefix} from './utf8';

type ReadAllowed = (path: string) => boolean;
type Redact = (text: string) => string;
export function captureVerificationDiff(
  workspaceRoot: string,
  changedPaths: readonly string[],
  readAllowed: ReadAllowed,
  redact: Redact,
  maxBytes?: number,
): string | undefined;
export function captureVerificationDiff(
  workspaceRoot: string,
  changedPaths: readonly string[],
  readAllowed: ReadAllowed,
  redact: Redact,
  maxBytes: number,
  signal: AbortSignal,
): Promise<string | undefined>;
export function captureVerificationDiff(
  workspaceRoot: string,
  changedPaths: readonly string[],
  readAllowed: ReadAllowed,
  redact: Redact,
  maxBytes = 12_000,
  signal?: AbortSignal,
): string | undefined | Promise<string | undefined> {
  const allowed = new Set(
    changedPaths.flatMap(raw => {
      const path = normalizeVerificationQaPath(raw);
      return path && readAllowed(path) && redact(path) === path ? [path] : [];
    }),
  );
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || !allowed.size || signal?.aborted)
    return signal ? Promise.resolve(undefined) : undefined;
  const canRead = (raw: string) => {
    const path = normalizeVerificationQaPath(raw);
    return !!path && allowed.has(path) && readAllowed(path);
  };
  const render = (report: WorkspaceDiffReport) => {
    if (!report.gitAvailable || report.state === 'error' || signal?.aborted) return;
    const diff = report.files
      .flatMap(file => {
        const path = normalizeVerificationQaPath(file.path);
        if (!path || !canRead(path) || !file.lines.length) return [];
        return [
          'diff -- file ' + JSON.stringify(path),
          ...file.lines.map(line => {
            const prefix = line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' ';
            // Every line of file content is framed as data, including multiline hunk text.
            return line.content
              .split(/\r?\n/)
              .map(content => prefix + content)
              .join('\n');
          }),
        ];
      })
      .join('\n');
    return diff ? fitUtf8Prefix(redact(diff), maxBytes) || undefined : undefined;
  };
  const options = {base: 'uncommitted' as const, canRead};
  return signal
    ? refreshWorkspaceGitDiff(workspaceRoot, {...options, signal}).then(render)
    : render(computeWorkspaceGitDiff(workspaceRoot, options));
}
