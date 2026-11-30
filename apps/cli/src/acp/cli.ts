import {startup, type Application} from '../bootstrap/startup';
import {serveAcp} from './server';

export async function acpCli(args: string[]): Promise<number> {
  if (args.length) {
    process.stderr.write('Usage: cosmew acp\n');
    return args.length === 1 && (args[0] === '--help' || args[0] === '-h') ? 0 : 64;
  }
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  let app: Application | undefined;
  try {
    app = startup();
    for (const notice of app.takeStartupNotices()) process.stderr.write(app.redactor.text(`Notice: ${notice}\n`));
    await app.migrationCleanup;
    await serveAcp(app, process.stdin, process.stdout, controller.signal);
    return 0;
  } catch {
    process.stderr.write('Cosmew ACP could not start or the transport failed.\n');
    return 1;
  } finally {
    try {
      try {
        await app?.shutdownCommands();
      } finally {
        app?.db.close();
      }
    } catch {
      process.stderr.write('Cosmew ACP could not release all runtime resources.\n');
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
  }
}
