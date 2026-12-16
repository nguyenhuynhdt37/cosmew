import {startup, type Application} from '../bootstrap/startup';

export interface WithApplicationOptions<T = unknown> {
  directory?: string;
  services?: Parameters<typeof startup>[1];
  controller?: AbortController;
  destroyStdinOnInterrupt?: boolean;
  redactNotices?: boolean;
  beforeStartup?: (signal: AbortSignal) => Promise<{done: true; result: T} | void>;
  onAfterStartup?: (app: Application) => void;
  onShutdownStart?: () => void;
  onAfterShutdown?: (app: Application | undefined) => void;
  onShutdownError?: (error: unknown) => void;
}

export async function closeApplication(
  app: Pick<Application, 'shutdownCommands' | 'db'>,
  options: {ignoreDbError?: boolean} = {},
): Promise<void> {
  try {
    await app.shutdownCommands();
  } finally {
    if (options.ignoreDbError) {
      try {
        app.db.close();
      } catch {
        /* Bỏ qua lỗi đóng hai lần khi tắt cưỡng bức. */
      }
    } else {
      app.db.close();
    }
  }
}

async function shutdownApplication(
  app: Application | undefined,
  onShutdownError?: (error: unknown) => void,
): Promise<void> {
  if (!app) return;
  try {
    await closeApplication(app);
  } catch (error) {
    if (onShutdownError) onShutdownError(error);
    else throw error;
  }
}

export async function withApplication<T>(
  options: WithApplicationOptions<T>,
  fn: (app: Application, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = options.controller ?? new AbortController();
  const interrupt = () => {
    controller.abort();
    if (options.destroyStdinOnInterrupt) process.stdin.destroy();
  };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  let app: Application | undefined;
  try {
    if (options.beforeStartup) {
      const early = await options.beforeStartup(controller.signal);
      if (early?.done) return early.result;
    }
    app = startup(options.directory, options.services);
    options.onAfterStartup?.(app);
    for (const notice of app.takeStartupNotices()) {
      const line = `Notice: ${notice}\n`;
      process.stderr.write(options.redactNotices ? app.redactor.text(line) : line);
    }
    await app.migrationCleanup;
    return await fn(app, controller.signal);
  } finally {
    options.onShutdownStart?.();
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    await shutdownApplication(app, options.onShutdownError);
    options.onAfterShutdown?.(app);
  }
}
