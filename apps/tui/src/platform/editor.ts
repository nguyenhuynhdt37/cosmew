import {spawn} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

/** Tách dòng lệnh `$VISUAL` / `$EDITOR` nhưng vẫn tôn trọng dấu nháy đơn/kép và ký tự thoát POSIX. */
export function splitEditorCommand(raw: string, platform: NodeJS.Platform = process.platform): string[] {
  const tokens: string[] = [];
  let current = '';
  let hasToken = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      hasToken = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (
        platform !== 'win32' &&
        ch === '\\' &&
        i + 1 < raw.length &&
        (raw[i + 1] === '"' || raw[i + 1] === '\\')
      ) {
        current += raw[++i]!;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === '\\' && platform !== 'win32' && i + 1 < raw.length) {
      current += raw[++i]!;
      hasToken = true;
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (hasToken) tokens.push(current);
  return tokens;
}

/** Chỉnh sửa trên bản sao riêng trong lúc host nhả quyền sở hữu terminal. Byte kế hoạch gốc giữ nguyên vẹn. */
export function createExternalEditor(options: {suspend?: (work: () => void | Promise<void>) => Promise<void>} = {}) {
  let editing = false;
  return async (text: string, preserveTrailingNewline = false): Promise<string | undefined> => {
    if (editing) return;
    editing = true;
    let directory: string | undefined;
    try {
      directory = await mkdtemp(join(tmpdir(), 'cosmew-edit-'));
      const file = join(directory, preserveTrailingNewline ? 'plan.md' : 'prompt.md');
      await writeFile(file, text, {mode: 0o600});
      const fallback = process.platform === 'win32' ? 'notepad.exe' : 'vi';
      const configured = (process.env.VISUAL || process.env.EDITOR || '').trim();
      const parts = splitEditorCommand(configured || fallback);
      const bin = parts[0] || fallback;
      const args = parts.length ? parts.slice(1) : [];
      let success = false;
      const work = async () => {
        success = await new Promise<boolean>(resolve => {
          const child = spawn(bin, [...args, file], {stdio: 'inherit'});
          child.once('error', () => resolve(false));
          child.once('exit', code => resolve(code === 0));
        });
      };
      if (options.suspend) await options.suspend(work);
      else await work();
      if (!success) throw new Error('The editor did not exit cleanly; the draft is unchanged.');
      const result = await readFile(file, 'utf8');
      return preserveTrailingNewline ? result : result.replace(/\n$/, '');
    } finally {
      editing = false;
      if (directory) await rm(directory, {recursive: true, force: true});
    }
  };
}
