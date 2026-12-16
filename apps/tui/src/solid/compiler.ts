import {createHash, randomUUID} from 'node:crypto';
import {readFileSync, type Stats} from 'node:fs';
import {lstat, mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {homedir} from 'node:os';
import {isAbsolute, join} from 'node:path';

export const requireSolidDependency = createRequire(import.meta.resolve('@opentui/solid'));
const options = {generate: 'universal', moduleName: '@opentui/solid'};
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

function compilerFingerprint(): string {
  // Chỉ đọc metadata; không bao giờ tải Babel khi khởi chạy với cache nóng.
  const versions = ['@babel/core', 'babel-preset-solid', '@babel/preset-typescript', '@opentui/solid'].map(name => [
    name,
    requireSolidDependency(`${name}/package.json`).version,
  ]);
  return JSON.stringify({
    revision: 1,
    implementation: digest(readFileSync(import.meta.path, 'utf8')),
    lock: digest(readFileSync(new URL('../../../../bun.lock', import.meta.url), 'utf8')),
    versions,
    options,
    bun: Bun.version,
    env: 'production',
    configFile: false,
    babelrc: false,
  });
}

/** Các module sinh ra thuộc cache người dùng, độc lập với thiết lập workspace và state. */
export function solidCacheDirectory(
  environment: Record<string, string | undefined> = process.env,
  home = homedir(),
): string {
  const cache = environment.XDG_CACHE_HOME;
  // Tái sử dụng bảo vệ ghi .cosmew tích hợp ngay cả khi XDG trỏ vào trong workspace.
  return join(cache && isAbsolute(cache) ? cache : join(home, '.cache'), 'cosmew', 'solid', '.cosmew');
}

function privateOwner(file: Stats): boolean {
  return process.platform === 'win32' || ((file.mode & 0o077) === 0 && file.uid === process.getuid?.());
}

async function checkDirectory(path: string) {
  const directory = await lstat(path);
  if (!directory.isDirectory() || !privateOwner(directory)) throw new Error('Untrusted Solid cache directory');
}

export interface SolidCompilerStats {
  transforms: number;
  diskHits: number;
  memoryHits: number;
  readFailures: number;
  writeFailures: number;
}

/** JS sinh ra định địa chỉ theo nội dung, không bao giờ là cấu hình Babel hay chương trình thực thi trong repository. */
export class SolidCompiler {
  private readonly modules = new Map<string, Promise<string>>();
  private fingerprint?: string;
  private readonly counters: SolidCompilerStats = {
    transforms: 0,
    diskHits: 0,
    memoryHits: 0,
    readFailures: 0,
    writeFailures: 0,
  };

  constructor(
    private readonly directory: () => string | undefined = solidCacheDirectory,
    private readonly revision = '',
    private readonly retain = true,
  ) {}

  stats(): SolidCompilerStats {
    return {...this.counters};
  }

  transform(source: string, filename: string): Promise<string> {
    this.fingerprint ??= compilerFingerprint();
    const key = digest(JSON.stringify([this.fingerprint, this.revision, filename, source]));
    const existing = this.modules.get(key);
    if (existing) {
      this.counters.memoryHits++;
      return existing;
    }
    const pending = this.load(source, filename, key);
    this.modules.set(key, pending);
    // Module runtime đã nằm trong registry của Bun. Chỉ giữ các lượt tải đang chạy
    // tại đây, trong khi bên gọi compiler độc lập cũng có thể memoize kết quả.
    void pending.then(
      () => {
        if (!this.retain) this.modules.delete(key);
      },
      () => this.modules.delete(key),
    );
    return pending;
  }

  private async load(source: string, filename: string, key: string): Promise<string> {
    const directory = this.directory();
    const path = directory && join(directory, `${key}.json`);
    if (path && directory) {
      try {
        await checkDirectory(directory);
        const file = await lstat(path);
        if (!file.isFile() || file.nlink !== 1 || !privateOwner(file) || file.size > 16 * 1024 * 1024)
          throw new Error('Untrusted Solid cache entry');
        const entry = JSON.parse(await readFile(path, 'utf8'));
        if (entry.key !== key || typeof entry.code !== 'string' || entry.hash !== digest(entry.code))
          throw new Error('Invalid Solid cache entry');
        this.counters.diskHits++;
        return entry.code;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.counters.readFailures++;
      }
    }
    const {transformAsync} = requireSolidDependency('@babel/core');
    const solid = requireSolidDependency('babel-preset-solid');
    const typescript = requireSolidDependency('@babel/preset-typescript');
    this.counters.transforms++;
    const result = await transformAsync(source, {
      filename,
      envName: 'production',
      configFile: false,
      babelrc: false,
      presets: [[solid, options], [typescript]],
    });
    if (typeof result?.code !== 'string') throw new Error('Solid compiler did not produce JavaScript');
    const code: string = result.code;
    if (path && directory) {
      const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
      try {
        await mkdir(directory, {recursive: true, mode: 0o700});
        await checkDirectory(directory);
        await writeFile(temporary, JSON.stringify({key, code, hash: digest(code)}), {mode: 0o600, flag: 'wx'});
        await rename(temporary, path);
      } catch {
        // Cache chỉ đọc hoặc đầy vẫn chạy kết quả khởi động đã biên dịch sẵn.
        this.counters.writeFailures++;
      } finally {
        await rm(temporary, {force: true}).catch(() => {});
      }
    }
    return code;
  }
}
