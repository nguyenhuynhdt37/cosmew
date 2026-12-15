import {HOOKS_HELP} from '../../help-text';
import {
  parseHooksCliArgs,
  runHooksAdd,
  runHooksEdit,
  runHooksImport,
  runHooksInstall,
  runHooksList,
  runHooksTemplates,
  runHooksTest,
  runHooksToggle,
  runHooksValidate,
  type HooksCliContext,
} from './actions';
import {createHooksRedactor, invalidHooksInput} from './format';
import {createHooksCliRuntime, type HooksCliOptions} from './runtime';

export {HOOKS_HELP, type HooksCliOptions};

const HOOKS_HANDLERS: Record<string, (ctx: HooksCliContext) => Promise<void> | void> = {
  list: runHooksList,
  status: runHooksList,
  templates: runHooksTemplates,
  search: runHooksTemplates,
  browse: runHooksTemplates,
  install: runHooksInstall,
  add: runHooksAdd,
  edit: runHooksEdit,
  enable: runHooksToggle,
  disable: runHooksToggle,
  remove: runHooksToggle,
  rm: runHooksToggle,
  validate: runHooksValidate,
  test: runHooksTest,
  import: runHooksImport,
};

export async function hooksCli(argv: string[], cliOptions: HooksCliOptions = {}): Promise<void> {
  const redact = createHooksRedactor();
  const {values, positionals} = parseHooksCliArgs(argv);
  const command = (positionals[0] ?? 'list').toLowerCase();
  if (values.help || command === 'help') {
    process.stdout.write(`Usage: cosmew hooks <command>\n\n${HOOKS_HELP}`);
    return;
  }
  const {manager, dispose} = createHooksCliRuntime(cliOptions, redact);
  try {
    const handler = HOOKS_HANDLERS[command];
    if (!handler) invalidHooksInput(`Unknown hooks subcommand "${command}". Run \`cosmew hooks --help\`.`);
    await handler({manager, values, positionals, command, asJson: Boolean(values.json), redact});
  } finally {
    await dispose();
  }
}
