import {lstatSync, openSync, readSync, closeSync} from 'node:fs';
import {basename, join} from 'node:path';
import type {Redactor} from '@cosmew/security';

const CORE_CODING_TERMS = [
  'Cosmew',
  'TypeScript',
  'JavaScript',
  'JSON',
  'TOML',
  'OAuth',
  'API',
  'CLI',
  'TUI',
  'SQLite',
  'MCP',
  'LSP',
  'regex',
  'async',
  'await',
  'localhost',
  'package.json',
  'tsconfig.json',
];

const SAFE_TOKEN_RE = /^[A-Za-z0-9._/-]{1,80}$/;

function readGitBranchPassive(workspaceRoot: string): string | null {
  try {
    const headPath = join(workspaceRoot, '.git', 'HEAD');
    const stat = lstatSync(headPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 512) return null;
    const fd = openSync(headPath, 'r');
    try {
      const buf = Buffer.alloc(Math.min(256, stat.size));
      const bytesRead = readSync(fd, buf, 0, buf.length, 0);
      const line = buf.subarray(0, bytesRead).toString('utf8').trim();
      if (!line.startsWith('ref: refs/heads/')) return null;
      const branch = line.slice('ref: refs/heads/'.length).trim();
      return SAFE_TOKEN_RE.test(branch) ? branch : null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/**
 * Tạo gợi ý từ vựng kỹ thuật đã lọc qua `Redactor` cho mô hình STT (tên dự án, nhánh Git đọc thụ động,
 * và các thuật ngữ lập trình phổ biến) mà không bao giờ khởi chạy chương trình từ repository.
 */
export function buildSanitizedVoiceVocabularyHint(options: {workspaceRoot?: string; redactor: Redactor}): string {
  const hints: string[] = [];
  if (options.workspaceRoot) {
    const repoName = basename(options.workspaceRoot).trim();
    if (repoName && SAFE_TOKEN_RE.test(repoName)) hints.push(`Project: ${repoName}`);
    const branch = readGitBranchPassive(options.workspaceRoot);
    if (branch) hints.push(`Branch: ${branch}`);
  }
  hints.push(`Terms: ${CORE_CODING_TERMS.join(', ')}`);
  return options.redactor.text(hints.join('. ')).slice(0, 500);
}
