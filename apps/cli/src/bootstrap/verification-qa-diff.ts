import {normalizeVerificationQaPath} from '@cosmew/contracts';
import {isVerificationScratchPath, refreshWorkspaceGitDiff} from '@cosmew/workspace';

type ReadAllowed = (path: string) => boolean;
type Redact = (text: string) => string;

function allowedVerificationPath(raw: string, readAllowed: ReadAllowed, redact: Redact): string | undefined {
  const path = normalizeVerificationQaPath(raw);
  return path && !isVerificationScratchPath(path) && readAllowed(path) && redact(path) === path ? path : undefined;
}

export async function captureVerificationChangedPaths(
  workspaceRoot: string,
  readAllowed: ReadAllowed,
  redact: Redact,
  signal?: AbortSignal,
): Promise<string[]> {
  if (signal?.aborted) return [];
  const allowedPath = (raw: string) => allowedVerificationPath(raw, readAllowed, redact);
  try {
    const report = await refreshWorkspaceGitDiff(workspaceRoot, {
      base: 'uncommitted',
      canRead: raw => !!allowedPath(raw),
      signal,
    });
    if (!report.gitAvailable || report.state === 'error' || signal?.aborted) return [];
    const paths = new Set<string>();
    for (const file of report.files) {
      const path = allowedPath(file.path);
      if (path) paths.add(path);
      if (paths.size === 64) break;
    }
    return [...paths];
  } catch {
    return [];
  }
}
