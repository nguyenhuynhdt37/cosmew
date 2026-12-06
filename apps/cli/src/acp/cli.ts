import {withApplication} from '../bootstrap/app-lifecycle';
import {serveAcp} from './server';

export async function acpCli(args: string[]): Promise<number> {
  if (args.length) {
    process.stderr.write('Usage: cosmew acp\n');
    return args.length === 1 && (args[0] === '--help' || args[0] === '-h') ? 0 : 64;
  }
  try {
    await withApplication(
      {
        redactNotices: true,
        onShutdownError: () => {
          process.stderr.write('Cosmew ACP could not release all runtime resources.\n');
        },
      },
      async (app, signal) => {
        await serveAcp(app, process.stdin, process.stdout, signal);
      },
    );
    return 0;
  } catch {
    process.stderr.write('Cosmew ACP could not start or the transport failed.\n');
    return 1;
  }
}
