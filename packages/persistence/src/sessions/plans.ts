import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import type {Database} from 'bun:sqlite';
import {FutrynError, planProposalSchema, planStateSchema, type PlanProposal, type PlanState} from '@cosmew/contracts';
import {slugifyPlanTitle} from './serialization';
import {cleanValue, invalidateSession, type SessionStoreContext} from './types';

export function savePlanProposal(ctx: SessionStoreContext, id: string, proposal: PlanProposal): PlanProposal {
  let createdPath: string | undefined;
  try {
    const parsed = planProposalSchema.parse(cleanValue(ctx, proposal));
    if (parsed.sessionId !== id) throw new FutrynError('STORAGE');
    // Kho lưu trữ bền vững tự chọn đường dẫn: bên gọi không bao giờ nhắm được vào tệp tuỳ ý.
    const database = ctx.db.query('PRAGMA database_list').get() as {file: string};
    if (database.file) {
      const directory = join(dirname(database.file), 'plans');
      mkdirSync(directory, {recursive: true, mode: 0o700});
      const stat = lstatSync(directory);
      if (
        stat.isSymbolicLink() ||
        !stat.isDirectory() ||
        (process.platform !== 'win32' && stat.mode & 0o077) ||
        (process.getuid && stat.uid !== process.getuid())
      )
        throw new FutrynError('STORAGE');
      parsed.revision ??= 1;
      const slug = slugifyPlanTitle(parsed.title);
      const stem = slug ? `${slug}-${parsed.id.slice(0, 8)}` : parsed.id;
      const path = join(directory, `${stem}-${parsed.revision}.md`);
      let fd: number;
      let created = false;
      try {
        fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
        created = true;
        createdPath = path;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        // Mở trước, rồi kiểm tra và đọc trên đúng inode đó; tuyệt đối không đi theo symlink bị đánh tráo.
        fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      }
      try {
        if (created) {
          writeFileSync(fd, parsed.plan);
          fsyncSync(fd);
        } else {
          const existing = fstatSync(fd);
          const expected = Buffer.from(parsed.plan, 'utf8');
          if (
            !existing.isFile() ||
            (process.platform !== 'win32' && existing.mode & 0o077) ||
            (process.getuid && existing.uid !== process.getuid()) ||
            existing.size !== expected.length
          )
            throw new FutrynError('STORAGE');
          // Đọc dư một byte để phát hiện tệp phình sau fstat mà không cấp phát theo kích thước tệp không tin cậy.
          const bytes = Buffer.alloc(expected.length + 1);
          const count = readSync(fd, bytes, 0, bytes.length, 0);
          if (count !== expected.length || !bytes.subarray(0, count).equals(expected)) throw new FutrynError('STORAGE');
        }
      } finally {
        closeSync(fd);
      }
      // Đảm bảo mục thư mục vừa tạo bền vững trên đĩa trước khi SQLite công bố đường dẫn.
      const directoryFd = openSync(directory, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        fsyncSync(directoryFd);
      } finally {
        closeSync(directoryFd);
      }
      parsed.path = ctx.redact(path);
    }
    ctx.db
      .query(
        'INSERT INTO session_plan_approval(conversation,data) VALUES(?,?) ON CONFLICT(conversation) DO UPDATE SET data=excluded.data',
      )
      .run(id, JSON.stringify(parsed));
    invalidateSession(ctx, id);
    return parsed;
  } catch {
    if (createdPath) {
      try {
        unlinkSync(createdPath);
      } catch {
        /* không có thẩm quyền từ tệp mồ côi */
      }
    }
    throw new FutrynError('STORAGE');
  }
}

export function loadPlanProposal(db: Database, id: string): PlanProposal | null {
  try {
    const row = db.query('SELECT data FROM session_plan_approval WHERE conversation=?').get(id) as {
      data: string;
    } | null;
    return row ? planProposalSchema.parse(JSON.parse(row.data)) : null;
  } catch {
    throw new FutrynError('STORAGE');
  }
}

export function savePlan(ctx: SessionStoreContext, id: string, plan: PlanState): void {
  try {
    ctx.db
      .query(
        'INSERT INTO session_plan(conversation,data) VALUES(?,?) ON CONFLICT(conversation) DO UPDATE SET data=excluded.data',
      )
      .run(id, JSON.stringify(planStateSchema.parse(plan)));
    invalidateSession(ctx, id);
  } catch {
    throw new FutrynError('STORAGE');
  }
}

export function loadPlan(db: Database, id: string): PlanState | null {
  try {
    const row = db.query('SELECT data FROM session_plan WHERE conversation=?').get(id) as {data: string} | null;
    return row ? planStateSchema.parse(JSON.parse(row.data)) : null;
  } catch {
    throw new FutrynError('STORAGE');
  }
}

export function deletePlan(ctx: SessionStoreContext, id: string): void {
  try {
    ctx.db.query('DELETE FROM session_plan WHERE conversation=?').run(id);
    invalidateSession(ctx, id);
  } catch {
    throw new FutrynError('STORAGE');
  }
}

export function unlinkUnreferencedPlanFiles(db: Database, paths: readonly string[]): void {
  try {
    const database = db.query('PRAGMA database_list').get() as {file: string} | null;
    if (!database?.file) return;
    const plansDir = resolve(dirname(database.file), 'plans');
    const dirStat = lstatSync(plansDir, {throwIfNoEntry: false});
    if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return;
    if (process.getuid && dirStat.uid !== process.getuid()) return;
    for (const planPath of paths) {
      try {
        const target = resolve(planPath);
        if (dirname(target) !== plansDir || !target.endsWith('.md')) continue;
        const fileStat = lstatSync(target, {throwIfNoEntry: false});
        if (!fileStat || fileStat.isSymbolicLink() || !fileStat.isFile()) continue;
        unlinkSync(target);
      } catch {
        // Dọn dẹp cố gắng tối đa sau khi commit; trạng thái SQLite đã được xoá.
      }
    }
  } catch {
    // Dọn dẹp cố gắng tối đa sau khi commit.
  }
}
