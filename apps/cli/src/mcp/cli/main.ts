import {FutrynError} from '@cosmew/contracts';
import {terminalText} from '@cosmew/security';
import {MCP_HELP} from '../../help-text';
import {installStdoutEpipeGuard} from '../../shared/startup-error';
import {executeMcpCliCommand} from './actions';
import {parseMcpCli} from './parse';

export {MCP_HELP};

/** Redact các chuỗi trước khi tuần tự hóa để dấu ngoặc kép/gạch chéo ngược trong thông tin xác thực không làm hỏng JSON. */
export function safeMcpOutput(value: unknown, redact: (text: string) => string): unknown {
  if (typeof value === 'string') return terminalText(redact(value));
  if (Array.isArray(value)) return value.map(item => safeMcpOutput(item, redact));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [terminalText(redact(key)), safeMcpOutput(entry, redact)]),
    );
  }
  return value;
}

export async function mcpCli(argv: string[], externalController?: AbortController): Promise<void> {
  const parsed = parseMcpCli(argv);
  const controller = externalController ?? new AbortController();
  const epipe = installStdoutEpipeGuard(controller);
  try {
    if (parsed.values.help) {
      if (!epipe.broken) process.stdout.write(MCP_HELP);
      return;
    }
    const {withApplication} = await import('../../app/app-lifecycle');
    await withApplication({controller, destroyStdinOnInterrupt: true}, async (app, signal) => {
      try {
        const value = await executeMcpCliCommand(app, parsed, signal);
        if (!epipe.broken) {
          process.stdout.write(
            JSON.stringify(
              safeMcpOutput(value, text => app.redactor.text(text)),
              null,
              parsed.values.json ? 0 : 2,
            ) + '\n',
          );
        }
      } catch (error) {
        if (epipe.broken) return;
        if (signal.aborted) throw new FutrynError('CANCELLED');
        throw error;
      }
    });
  } finally {
    epipe.dispose();
  }
}
