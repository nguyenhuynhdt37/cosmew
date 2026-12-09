import {parseArgs} from 'node:util';
import {checkForUpdate} from './check';
import type {InstallMethod} from './detect';
import {runSelfUpdate} from './install';

const VALID_METHODS = new Set<string>(['auto', 'npm', 'bun', 'pnpm', 'yarn', 'homebrew', 'standalone', 'source']);

export const UPDATE_HELP = `Cosmew self-updater

Usage:
  cosmew update [options]
  cosmew upgrade [options]

Options:
  --check                   Check if a newer version is available without installing
  --version <semver>        Install a specific version (e.g. 0.3.0)
  --channel <dist-tag>      npm dist-tag channel (default: latest)
  --method <method>         Override installer: auto|npm|bun|pnpm|yarn|homebrew|standalone
  --force                   Reinstall even if already on the target version
  --json                    Print structured JSON output
  -h, --help                Show this help text

Environment:
  COSMEW_NO_UPDATE_CHECK=1  Disable automatic startup update checks
  COSMEW_UPDATE_CHANNEL     Override default dist-tag channel
`;

export async function updateCli(args: string[], update = runSelfUpdate): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      strict: true,
      options: {
        check: {type: 'boolean', default: false},
        version: {type: 'string'},
        channel: {type: 'string'},
        method: {type: 'string', default: 'auto'},
        force: {type: 'boolean', default: false},
        json: {type: 'boolean', default: false},
        help: {type: 'boolean', short: 'h', default: false},
      },
    });
  } catch (error) {
    process.stderr.write(`Invalid update options: ${error instanceof Error ? error.message : String(error)}\n`);
    process.stderr.write(UPDATE_HELP);
    return 2;
  }

  const {values, positionals} = parsed;
  if (values.help) {
    process.stdout.write(UPDATE_HELP);
    return 0;
  }

  const positionalAction = positionals[0]?.trim();
  const checkOnly = values.check || positionalAction === 'check';
  const targetVersion =
    values.version ?? (positionalAction && positionalAction !== 'check' ? positionalAction : undefined);

  const method = values.method ?? 'auto';
  if (!VALID_METHODS.has(method)) {
    process.stderr.write(`Unknown --method "${method}". Expected one of: ${[...VALID_METHODS].join(', ')}.\n`);
    return 2;
  }

  if (checkOnly) {
    try {
      const result = await checkForUpdate({
        channel: values.channel,
        force: true,
        ...(method !== 'auto' ? {installMethod: method as InstallMethod} : {}),
      });
      if (values.json) {
        process.stdout.write(JSON.stringify(result) + '\n');
      } else if (result.updateAvailable) {
        process.stdout.write(
          `Update available: Cosmew v${result.latestVersion} (current v${result.currentVersion}, install: ${result.installMethod}).\n` +
            `Run \`cosmew update\` to upgrade. Release notes: ${result.releaseUrl}\n`,
        );
      } else {
        process.stdout.write(
          `Cosmew is up to date (v${result.currentVersion}, channel: ${result.channel}, install: ${result.installMethod}).\n`,
        );
      }
      return 0;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (values.json) {
        process.stdout.write(JSON.stringify({status: 'failed', message}) + '\n');
      } else {
        process.stderr.write(`Could not check for updates: ${message}\n`);
      }
      return 1;
    }
  }

  const result = await update({
    targetVersion,
    channel: values.channel,
    method: method as InstallMethod | 'auto',
    force: values.force,
  });

  if (values.json) {
    process.stdout.write(JSON.stringify(result) + '\n');
  } else if (result.status === 'failed') {
    process.stderr.write(`${result.message}\n`);
  } else {
    process.stdout.write(`${result.message}\n`);
  }
  return result.status === 'failed' ? 1 : 0;
}
