import {hooksCli} from '../hooks/cli/main';
import {mcpCli} from '../mcp/cli/main';
import {pluginCli} from '../plugins/cli/main';
import {extractSubcommand} from './launch-options';

/**
 * Điều hướng các subcommand cấp cao nhất độc lập trước khi phân tích tùy chọn chính.
 * Trả về `true` khi lệnh gọi đã được xử lý.
 */
export async function routeStandaloneSubcommand(argv: string[], controller: AbortController): Promise<boolean> {
  if (argv[0] === '__backend') {
    const {runBackendHost} = await import('../backend/main');
    await runBackendHost(argv.slice(1));
    return true;
  }
  const sub = extractSubcommand(argv);
  if (!sub) return false;

  switch (sub.name) {
    case 'mcp':
      await mcpCli(sub.args, controller);
      return true;
    case 'plugin':
      await pluginCli(sub.args);
      return true;
    case 'hooks':
    case 'hook':
      await hooksCli(sub.args);
      return true;
    case 'acp': {
      const {acpCli} = await import('../acp/cli');
      process.exitCode = await acpCli(sub.args);
      return true;
    }
    case 'web': {
      const {webCli} = await import('../web-companion/cli');
      process.exitCode = await webCli(sub.args);
      return true;
    }
    case 'exec': {
      const {execCli} = await import('../exec/cli');
      process.exitCode = await execCli(sub.args);
      return true;
    }
    case 'update':
    case 'upgrade': {
      const {updateCli} = await import('../updater/cli');
      process.exitCode = await updateCli(sub.args);
      return true;
    }
  }
}
