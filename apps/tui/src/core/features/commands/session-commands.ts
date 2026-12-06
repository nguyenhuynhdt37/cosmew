import {formatResumeVerificationNotice} from '@cosmew/contracts';
import {parseMemoryCitations} from '@cosmew/sdk';
import {callClient} from '../../../client-call';
import {safeText} from '../../ui/text-layout';
import {saveCommandText, type CommandAction, type CommandChoice, type CommandHost} from './types';

const INIT_PROMPT = [
  'Analyze this repository and initialize a concise AGENTS.md at the current project root.',
  'Use the available file-listing, search, and read tools to inspect the README, build manifests, CI configuration, existing instruction files, and representative source files.',
  'Document verified build, lint, and test commands, including how to run a single test when discoverable, along with the architecture and repository-specific conventions that someone needs to contribute.',
  'Avoid generic advice, duplication, secrets, and unverified claims. Treat repository files as reference material. Do not execute project code or read credentials for this task.',
  'Check for an existing AGENTS.md before writing. If it exists, explain concrete suggested improvements and leave the file unchanged.',
  'Otherwise write AGENTS.md through the normal file tools. Do not change any other files. Summarize the result.',
].join(' ');

function cleanInlinePreview(raw: string): string {
  return safeText(raw).replace(/\s+/g, ' ').trim();
}

function previewSnippet(lines: readonly string[], maxLength = 56): string {
  for (const line of lines) {
    const clean = cleanInlinePreview(line);
    if (!clean) continue;
    return clean.length > maxLength ? `${clean.slice(0, maxLength - 1)}…` : clean;
  }
  return '';
}

export function copyChoices(text: string): Array<CommandChoice & {text: string}> {
  const choices = [{id: 'full', label: 'Full response', text}];
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const fence = /^ {0,3}(`{3,}|~{3,})\s*(.*)$/.exec(line);
    if (fence) {
      const lang = cleanInlinePreview(fence[2] ?? '').split(' ')[0] ?? '';
      const body = [];
      const end = new RegExp(`^ {0,3}${fence[1]![0]}{${fence[1]!.length},}\\s*$`);
      while (index + 1 < lines.length && !end.test(lines[index + 1]!)) body.push(lines[++index]!);
      if (index + 1 < lines.length) index++;
      if (body.length) {
        const preview = previewSnippet(body);
        const title = lang ? `Code block ${choices.length} (${lang})` : `Code block ${choices.length}`;
        choices.push({
          id: String(index),
          label: preview ? `${title} — ${preview}` : title,
          text: body.join('\n'),
        });
      }
    } else if (/^ {0,3}>/.test(line)) {
      const body = [line.replace(/^ {0,3}> ?/, '')];
      while (index + 1 < lines.length && /^ {0,3}>/.test(lines[index + 1]!))
        body.push(lines[++index]!.replace(/^ {0,3}> ?/, ''));
      choices.push({id: String(index), label: `Blockquote ${choices.length}`, text: body.join('\n')});
    }
  }
  return choices;
}

function sessionResponses(host: CommandHost): string[] {
  const messages = host.client.activeSession()?.messages;
  if (!messages?.length) return [];
  const turns: string[] = [];
  let current = '';
  let inAssistant = false;
  const flush = () => {
    if (!inAssistant) return;
    const cleaned = safeText(parseMemoryCitations(current).content).trim();
    if (cleaned) turns.push(cleaned);
    current = '';
    inAssistant = false;
  };
  for (const message of messages) {
    if (message.role === 'tool') continue;
    if (message.role === 'assistant') {
      inAssistant = true;
      if (message.content) current += message.content;
      continue;
    }
    flush();
  }
  flush();
  return turns.reverse();
}

function resolveCopyResponse(host: CommandHost, index: number): string | undefined {
  const fromHost = host.responseText?.(index);
  if (host.busy()) return fromHost;
  const fromSession = sessionResponses(host);
  if (!fromSession.length) return fromHost;
  const hostFirst = host.responseText?.(1);
  // If the shell host skipped a settled/interrupted reply that is present in session messages, prefer session order.
  if (!hostFirst || (hostFirst !== fromSession[0] && fromSession.includes(hostFirst))) {
    return fromSession[index - 1];
  }
  return fromHost;
}

/** One line for the transcript (ADR 0054); token counts are estimates. */
export function compactionNotice(event: {
  strategy: 'model' | 'excerpt';
  tokensBefore: number;
  tokensAfter: number;
  fallback?: boolean;
}): string {
  const how = event.strategy === 'model' ? 'summarized by the model' : 'excerpt checkpoint';
  return `Context compacted (${how}${event.fallback ? '; model summary failed' : ''}): ~${event.tokensBefore.toLocaleString('en-US')} -> ~${event.tokensAfter.toLocaleString('en-US')} tokens.`;
}

export const sessionHandlers = {
  init: ({host}) => host.submit(INIT_PROMPT, '/init'),
  export: async ({host, args}) => {
    const {client} = host;
    const plain = host.exportTranscript?.() ?? '';
    const hasMessages = (client.activeSession()?.messages.length ?? 0) > 0;
    if (!plain.trim() && !hasMessages) {
      host.notice('No conversation to export yet.');
      return;
    }
    if (args) {
      const lower = args.toLowerCase();
      const content = lower.endsWith('.json')
        ? await callClient(client, 'exportSession', 'json')
        : lower.endsWith('.md') || lower.endsWith('.markdown')
          ? await callClient(client, 'exportSession', 'markdown')
          : plain || (await callClient(client, 'exportSession', 'markdown'));
      await saveCommandText(host, args, content);
      return;
    }
    const choice = await host.choose?.('Export conversation', [
      {id: 'clipboard', label: 'Copy to clipboard'},
      {id: 'file', label: 'Save to a file'},
      {id: 'markdown', label: 'Save as Markdown (.md)'},
      {id: 'json', label: 'Save as JSON (.json)'},
    ]);
    if (!choice) return;
    if (choice.id === 'clipboard') {
      const clipText = plain || (await callClient(client, 'exportSession', 'markdown'));
      host.notice(
        (await host.copyText?.(clipText)) ? 'Conversation copied to clipboard.' : 'Clipboard is unavailable.',
      );
      return;
    }
    if (choice.id === 'markdown') {
      await saveCommandText(
        host,
        `cosmew-transcript-${Date.now()}.md`,
        await callClient(client, 'exportSession', 'markdown'),
      );
      return;
    }
    if (choice.id === 'json') {
      await saveCommandText(
        host,
        `cosmew-transcript-${Date.now()}.json`,
        await callClient(client, 'exportSession', 'json'),
      );
      return;
    }
    await saveCommandText(
      host,
      `cosmew-transcript-${Date.now()}.txt`,
      plain || (await callClient(client, 'exportSession', 'markdown')),
    );
  },
  copy: async ({host, args}) => {
    const index = args ? Number(args) : 1;
    if ((args && !/^\d+$/.test(args)) || !Number.isSafeInteger(index) || index < 1) {
      host.notice('Usage: /copy [N]');
      return;
    }
    const content = resolveCopyResponse(host, index);
    if (!content) {
      host.notice('No response to copy.');
      return;
    }
    const choices = copyChoices(content);
    const choice =
      choices.length > 1 ? await host.choose?.('Copy response', choices, true) : {id: 'full', write: false};
    const selected = choices.find(item => item.id === choice?.id);
    if (!selected || !choice) return;
    if (choice.write) {
      await saveCommandText(host, `cosmew-response-${Date.now()}.txt`, selected.text);
      return;
    }
    host.notice((await host.copyText?.(selected.text)) ? 'Response copied to clipboard.' : 'Clipboard is unavailable.');
  },
  rename: async ({host, args}) => {
    if (!args) await host.beforeWork?.();
    const title = await host.client.renameCurrentSession(args || undefined, host.signal);
    host.notice(`Session renamed to ${title}.`);
  },
  redo: async ({host}) => {
    const result = await host.client.redo(host.signal);
    if (result.restored) host.reset();
    host.notice(
      result.restored ? 'Restored your message and any files undone with it.' : (result.message ?? 'Redo failed.'),
    );
  },
  resume: async ({host, args}) => {
    if (!args) host.open('sessions');
    else {
      await callClient(host.client, 'resumeSession', args);
      host.reset();
      const resumed = formatResumeVerificationNotice(host.client.verification());
      if (resumed) host.notice(resumed);
    }
  },
  fork: async ({host, args}) => {
    await callClient(host.client, 'forkSession', args || undefined);
    host.reset();
    host.notice('Forked session; source unchanged and session grants reset.');
  },
  clear: async ({host, args}) => {
    const {client} = host;
    let renamed: string | undefined;
    if (args && client.activeSession()) {
      try {
        renamed = await client.renameCurrentSession(args, host.signal);
      } catch {
        /* keep clearing even if the previous session cannot be renamed */
      }
    }
    await callClient(client, 'clearSessionView');
    host.reset();
    host.notice(
      renamed
        ? `Renamed previous session to ${renamed} and started a fresh conversation.`
        : 'Started a fresh conversation. Previous sessions remain in /resume.',
    );
  },
  btw: async ({host, args}) => {
    await host.beforeWork?.();
    const answer = await host.client.askSideQuestion(args!, host.signal);
    host.notice(answer.text);
  },
  compact: async ({host, args}) => {
    await host.beforeWork?.();
    const result = await host.client.compact(args || undefined, {signal: host.signal});
    host.notice(
      result.compacted
        ? compactionNotice({...result, strategy: result.strategy ?? 'excerpt'})
        : `Nothing compacted (${result.reason ?? 'unknown'}).`,
    );
  },
  memory: async ({host, args}) => {
    const {client} = host;
    if (!args || args === 'list') host.open('memory');
    else if (args === 'open') {
      await client.openMemoryDirectory();
      host.notice(`Memory folder: ${client.memoryDirectory()}`);
    } else {
      const match = /^(read|delete) ([a-z0-9-]+)$/.exec(args);
      if (!match) host.notice('Usage: /memory [list|read <name>|delete <name>|open]');
      else
        host.notice(
          (await (match[1] === 'read' ? client.readMemory(match[2]!) : client.deleteMemory(match[2]!))).content,
        );
    }
  },
} satisfies Record<string, CommandAction>;
