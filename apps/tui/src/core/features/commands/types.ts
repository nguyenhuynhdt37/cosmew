import type {CosmewClient, DisplayMode, SlashCommandDef} from '@cosmew/sdk';
import type {TuiUpdateCheck, TuiUpdateResult} from '../../../types';

export interface CommandHost {
  client: CosmewClient;
  signal?: AbortSignal;
  beforeWork?(): Promise<void>;
  busy(): boolean;
  open(route: string, args?: string): void;
  notice(text: string): void;
  reset(): void;
  setTheme?(id: string): Promise<unknown>;
  displayMode?(): DisplayMode;
  setDisplayMode?(mode: DisplayMode): Promise<void> | void;
  checkForUpdate?(options?: {force?: boolean; signal?: AbortSignal}): Promise<TuiUpdateCheck | null>;
  runUpdate?(options?: {targetVersion?: string; force?: boolean; signal?: AbortSignal}): Promise<TuiUpdateResult>;
  copyText?(text: string): Promise<boolean>;
  responseText?(index: number): string | undefined;
  choose?(
    title: string,
    choices: readonly CommandChoice[],
    writeKey?: boolean,
  ): Promise<{id: string; write: boolean} | undefined>;
  exportTranscript?(): string;
  editPlanFile?(initialText: string): Promise<string | undefined>;
  submit(text: string, label?: string): boolean | Promise<boolean>;
  exit(): void;
}

export interface CommandChoice {
  id: string;
  label: string;
}

export interface CommandContext {
  host: CommandHost;
  def: SlashCommandDef;
  args: string;
  typed: string;
}

export type CommandAction = (context: CommandContext) => Promise<boolean | void> | boolean | void;

export async function saveCommandText(host: CommandHost, filename: string, content: string): Promise<void> {
  await host.beforeWork?.();
  const result = await host.client.createCommandFile(filename, content, host.signal);
  host.notice(result.status === 'ok' ? `Created ${filename}.` : `Could not create ${filename}. ${result.content}`);
}
