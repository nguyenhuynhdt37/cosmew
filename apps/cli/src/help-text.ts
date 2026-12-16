export const MCP_HELP = `  mcp [list] [--managed] [--json]
  mcp get NAME | search QUERY [--cursor CURSOR] | recommended
  mcp add|edit NAME --url URL
  mcp add NAME --command EXE [--args '["arg"]']
  mcp add NAME -- EXE [ARG...]
  mcp add --from-stdin [--yes] [--json]
  mcp import [--from ID] [--all] [--yes] [--json]
  mcp env NAME [KEY=VALUE | KEY= | KEY --secret]
    KEY= deletes the variable. Use --secret for hidden entry of a credential.
    Import IDs: claude-code, claude-desktop, cursor, codex, vscode, gemini, opencode.
    Without --yes, imports require terminal confirmation.
  mcp install NAME --package PACKAGE --version EXACT [--integrity SHA512] [--lockfile FILE] [--bin NAME]
  mcp update NAME --version EXACT [--integrity SHA512] [--lockfile FILE] [--bin NAME]
  mcp rollback NAME
  mcp login|logout|enable|disable|reconnect|doctor|remove NAME
  mcp credentials NAME [--bearer-stdin | --clear]
    GitHub MCP login prompts for a personal access token.
    Credentials are read hidden on a terminal, or from stdin; never pass a token in argv.
    Only user MCP configuration is managed. Project MCP files are not started.
`;

export const PLUGIN_HELP = `  plugin [list] [--json]
  plugin recommended [--json]
  plugin search QUERY [--category CAT] [--marketplace NAME] [--github] [--json]
  plugin info ID [--json]
  plugin install <PATH|owner/repo|https://...|plugin@marketplace|npm:pkg> [--ref REF] [--subpath DIR] [--json]
  plugin add <PATH|owner/repo|https://...|plugin@marketplace|npm:pkg> [--ref REF] [--subpath DIR] [--json]
  plugin import [--from claude-code|codex|cursor|gemini] [--all] [--yes] [--json]
  plugin update [ID] [--json]
  plugin rollback ID [--json]
  plugin doctor [ID] [--json]
  plugin uninstall ID [--json]
  plugin enable ID [--json]
  plugin disable ID [--json]
  plugin trust ID [--hash SHA256] [--json]
  plugin revoke ID [--json]
  plugin reload [--json]
  plugin marketplace list [--json]
  plugin marketplace add <PATH|owner/repo|https://...> [--ref REF] [--json]
  plugin marketplace remove NAME [--json]
  plugin marketplace refresh [NAME] [--json]
    User-scoped plugins live under ~/.cosmew/plugins/.
    Supports Cosmew, Claude Code (.claude-plugin), Codex (.codex-plugin / plugin.toml), Cursor, and Gemini formats.
    Hooks and MCP servers declared by a plugin remain disabled until you approve its exact SHA-256 hash.
    Repository directories are never automatically loaded as plugins.
`;

export const HOOKS_HELP = `  hooks [list] [--all] [--json]
  hooks templates [QUERY] [--category CAT] [--event EVENT] [--json]
  hooks search QUERY [--category CAT] [--event EVENT] [--json]
  hooks install <TEMPLATE_ID> [--scope user|local|project] [--matcher REGEX] [--json]
  hooks add --event EVENT (--command CMD | --url URL | --prompt TEXT | --mcp SERVER:TOOL)
    [--matcher REGEX] [--scope user|local|project] [--timeout-ms MS] [--async]
    [--on-failure continue|block] [--status-message TEXT] [--disabled] [--json]
  hooks edit ID --event EVENT (--command CMD | --url URL | --prompt TEXT | --mcp SERVER:TOOL)
    [--matcher REGEX] [--scope user|local|project] [--timeout-ms MS] [--async] [--on-failure continue|block] [--json]
  hooks enable ID [--json]
  hooks disable ID [--json]
  hooks remove ID [--json]
  hooks test ID [--live] [--tool NAME] [--input-json JSON] [--json]
  hooks import [--from claude-code|codex|claude-project] [--include-workspace] [--scope user|local] [--yes] [--json]
  hooks validate [ID] [--json]
    Defaults to user scope (~/.cosmew/settings.json). Repository settings files are never auto-trusted.
`;

export const CLI_HELP = `Cosmew (cosmew) provider, authentication & TUI CLI

  providers list | add [id] | show <id> | test | remove <id>
    add [--url <base-url>] --protocol chat|responses|anthropic|gemini|azure|bedrock|vertex|vertex-anthropic
        [--name <label>] --catalog openai|anthropic|gemini|ollama|bedrock|manual [--models a,b]
        [--catalog-url <url>] [--no-auth] [--auth-mode api-key|aws-sigv4|google-adc|none]
        [--aws-region <region>] [--aws-profile <profile>]
        [--gcp-project <id> --gcp-location <loc> [--credential-file <path>]]
        [--azure-api-version <ver>] [--azure-api-mode chat|responses] [--azure-deployment-urls]
        [--env-key NAME] [--header Name=Value]... [--env-header Name=ENV_NAME]... [--query name=value]...
        [--auth-command <exe> [--auth-arg <arg>]...] [--idle-timeout-ms n] [--request-retries n]
        [--stream-retries n] [--replay-reasoning]
        Writes [model_providers.<id>] in ~/.cosmew/config.toml (user-level only; no tokens in the file).
  login --provider <id> (alias of auth login)
  login "<base-url> | <api-key> | [model]" | login <base-url> [--key-stdin|--no-auth] [--model <id>]
  logout [--account <id-or-alias>] | status | doctor
${MCP_HELP.trimEnd()}
${PLUGIN_HELP.trimEnd()}
${HOOKS_HELP.trimEnd()}
  auth login --provider <id> [--alias <alias>] [--env KEY_VARIABLE | --key-stdin]
    [--method api-key|env|none|oauth-browser] [--model <manual-model-id>]
  auth list | methods | status [--account <id-or-alias>] | logout --account <id-or-alias>
    login --account <existing-id-or-alias> reauthenticates and preserves its stable ID.
  accounts list | use <id-or-alias> | rename <id-or-alias> --alias <new> | remove <id-or-alias>
  models list | search <query> | info <model-id> | add <manual-model-id> | select <model-id>
    [--account <id-or-alias>] [--offline] [--all] [--capability streaming|tools|vision|reasoning]
    models sync-metadata: refresh advisory https://models.dev/api.json (also used during online discovery)
    models image [list | use <model> [--account <id-or-alias>] | clear] [--json]
  model doctor [--generate] [--account <id-or-alias>]
  themes list [--json] | get | set <auto|dark|light> [--project]
  themes mode <auto|dark|light> [--project] | animation [--speed <n>] [--motion smooth|grid]
    [--cell-size <1..4>] [--veil <0..0.95>] [--enabled true|false] [--reduced-motion true|false]
  themes export [<theme-id>]
  themes remove <custom-theme-id> | reset [--project]
  cosmew resume <id> | cosmew --resume <id>
  cosmew [tui] [--inline | --fullscreen | --view inline|fullscreen] [--standalone] [--permission-mode default|acceptEdits|plan|bypassPermissions] [--dangerously-skip-permissions]
    [--allowedTools <rules>] [--disallowedTools <rules>]
    --inline uses native terminal scrollback; --fullscreen uses the full-screen workspace (also COSMEW_DISPLAY_MODE).
    --standalone uses a backend tied to this TUI (also COSMEW_STANDALONE=1).
  cosmew [chat] [--project] [--max-output-tokens <n>] [--max-estimated-cost-usd <n>]
  cosmew run [--json] < message.txt
  cosmew acp                     Serve the Agent Client Protocol over stdio
  cosmew web [--port <n>] [--cd <dir>] [--permission-mode default|acceptEdits|plan]
                                 Start the loopback-only Local Web Companion UI
  cosmew update | upgrade [--check] [--version <semver>] [--channel <tag>] [--method <m>] [--force] [--json]
  cosmew exec <prompt|-|--goal <objective>> --cd|-C <dir> [--json] [--permission-mode default|acceptEdits|plan|bypassPermissions]
    [--dangerously-skip-permissions] [--allowedTools <rules>] [--disallowedTools <rules>]
    [--output-last-message|-o <file>] [--account <id>] [--model <id>] [--verify-account]

Options: --json, --help (-h), --version (-v), --continue (-c), --account <id>, --model <id>, --project.
API keys are entered hidden, from secret-manager stdin, or referenced by environment
variable NAME. Never pass a key as an argument. Default storage: ~/.cosmew (0700). An existing ~/.futryn or ~/.hannes is renamed there once; it is not merged.
COSMEW_HOME overrides storage.
Canonical TUI commands follow Claude Code: /login, /logout, /model, /image-model (/imgmodel), /status,
  /config [key=value ...], /permissions, /mcp, /theme, /view (/inline /fullscreen), /resume,
  /usage (/cost /stats), /context [all], /effort <level|auto|status>,
  /clear [name], /compact [focus], /code-review (/review), /help, /doctor (/checkup), /update (/upgrade), /exit.
  Commands unavailable in this build stay parseable and report an explicit diagnostic.
Start Cosmew in any project: cosmew. From source: bun run cosmew. Existing administration commands remain supported.
Sign in via /login: one row per vendor, then subscription or API key. Account names
are automatic. ChatGPT signs in through the API (OAuth); Cosmew runs every request itself,
no external agent runtime is started. Claude subscription
sign-in requires Anthropic approval. OpenRouter OAuth uses OpenRouter API credits.
Local logout deletes COSMEW credentials; remote revocation is provider-managed.
`;
