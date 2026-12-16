import type {CommandHost} from './types';

export function commandTranslator(host: CommandHost): (en: string, vi: string) => string {
  return (en, vi) => (host.uiLanguage === 'vi' ? vi : en);
}

export async function saveCommandText(host: CommandHost, filename: string, content: string): Promise<void> {
  await host.beforeWork?.();
  const result = await host.client.createCommandFile(filename, content, host.signal);
  host.notice(result.status === 'ok' ? `Created ${filename}.` : `Could not create ${filename}. ${result.content}`);
}
