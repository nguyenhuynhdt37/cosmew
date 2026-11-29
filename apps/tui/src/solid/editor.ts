import {spawn} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

/** Edit a private copy while the host releases terminal ownership. Plan bytes stay intact. */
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
      const [bin, ...args] = (
        process.env.VISUAL ||
        process.env.EDITOR ||
        (process.platform === 'win32' ? 'notepad.exe' : 'vi')
      )
        .trim()
        .split(/\s+/);
      let success = false;
      const work = async () => {
        success = await new Promise<boolean>(resolve => {
          const child = spawn(bin!, [...args, file], {stdio: 'inherit'});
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
