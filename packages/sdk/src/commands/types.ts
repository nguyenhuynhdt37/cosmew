export type CommandOverlay =
  | 'usage'
  | 'context'
  | 'effort'
  | 'themes'
  | 'language'
  | 'models'
  | 'image-models'
  | 'sessions'
  | 'sandbox'
  | 'permissions'
  | 'diff'
  | 'settings'
  | 'status'
  | 'help'
  | 'agents'
  | 'background-tasks'
  | 'connect'
  | 'mcp'
  | 'hooks'
  | 'plugins'
  | 'extensions'
  | 'rewind'
  | 'undo';

export type CommandHandler =
  | 'overlay'
  | 'redo'
  | 'effort'
  | 'fast'
  | 'sandbox'
  | 'permissions'
  | 'backend'
  | 'model'
  | 'resume'
  | 'fork'
  | 'doctor'
  | 'update'
  | 'login'
  | 'logout'
  | 'accounts'
  | 'clear'
  | 'compact'
  | 'autocompact'
  | 'btw'
  | 'add-dir'
  | 'reload-skills'
  | 'plugins'
  | 'reload-plugins'
  | 'loop'
  | 'schedule'
  | 'batch'
  | 'setup-cloud'
  | 'skills'
  | 'goal'
  | 'memory'
  | 'exit'
  | 'keybindings'
  | 'init'
  | 'export'
  | 'copy'
  | 'rename'
  | 'mode'
  | 'view'
  | 'unavailable';

export interface SlashCommandDef {
  /** Dispatch key, interpreted by the UI command router; every definition has one handler. */
  handler: CommandHandler;
  overlay?: CommandOverlay;
  requires?: 'model' | 'workspace' | 'independent';
  autocomplete?: boolean;
  help?: boolean;
  command: string;
  aliases: string[];
  title: string;
  description: string;
  category: 'Navigation' | 'Appearance' | 'Providers & Models' | 'Sessions' | 'Workspace & Security';
  shortcut?: string;
  arguments?: 'optional' | 'required';
  duringRequest?: boolean;
  /** Read-only inspection may be available while mutating arguments remain blocked. */
  argumentsDuringRequest?: boolean;
  unavailable?: string;
}

export interface ParsedSlashCommand {
  definition?: SlashCommandDef;
  args: string;
  input: string;
  error?: string;
}
