import {expect, test} from 'bun:test';
import type {Message} from '@cosmew/contracts';
import {SLASH_COMMANDS} from '@cosmew/sdk';
import {createClientFixture} from '../../testing/client-fixture';
import {routeCommand} from '../commands';
import {copyChoices, sessionHandlers} from './session-commands';
import type {CommandChoice, CommandHost} from './types';

function makeHost(overrides: Partial<CommandHost> = {}, messages: Message[] = []) {
  const {client} = createClientFixture();
  if (messages.length) {
    client.activeSession = () => ({
      id: 'session-copy',
      selection: {accountId: 'acc', modelId: 'sample-model', providerId: 'sample'},
      messages,
    });
  }
  const notices: string[] = [];
  const copied: string[] = [];
  const host: CommandHost = {
    client,
    busy: () => false,
    open: () => {},
    notice: text => notices.push(text),
    reset: () => {},
    submit: () => false,
    exit: () => {},
    copyText: async text => {
      copied.push(text);
      return true;
    },
    ...overrides,
  };
  return {host, notices, copied};
}

test('copyChoices labels code blocks with language and concise first-line preview', () => {
  const longBody = `export function parseVeryLongParserLimitConfigurationOptionName(input: string): number { return Number(input); }`;
  const markdown = [
    'Intro',
    '',
    '```ts',
    '',
    'export function parseLimit(value: string) {',
    '  return Number(value);',
    '}',
    '```',
    '',
    '~~~',
    'echo plain block',
    '~~~',
    '',
    '```python',
    longBody,
    '```',
    '',
    '> Quoted section',
  ].join('\n');

  const choices = copyChoices(markdown);
  expect(choices.map(choice => choice.label)).toEqual([
    'Full response',
    'Code block 1 (ts) — export function parseLimit(value: string) {',
    'Code block 2 — echo plain block',
    `Code block 3 (python) — ${longBody.slice(0, 55)}…`,
    'Blockquote 4',
  ]);
  expect(choices[1]!.text).toContain('return Number(value);');
  expect(choices[2]!.text).toBe('echo plain block');
});

test('/copy allows copying the latest interrupted turn with useful text while ignoring streaming or empty turns', async () => {
  const seenChoices: CommandChoice[][] = [];
  const {host, notices, copied} = makeHost(
    {
      // Simulate shell host skipping the interrupted reply at index 1 and returning the older completed reply instead.
      responseText: index => (index === 1 ? 'Completed earlier reply' : undefined),
      choose: async (_title, choices) => {
        seenChoices.push([...choices]);
        return {id: choices[1]!.id, write: false};
      },
    },
    [
      {role: 'user', content: 'First prompt'},
      {role: 'assistant', content: 'Completed earlier reply'},
      {role: 'user', content: 'Interrupted prompt'},
      {
        role: 'assistant',
        content: 'Partial answer\n\n```ts\nconst partial = true;\n```',
      },
    ],
  );

  await routeCommand(host, '/copy');
  expect(seenChoices[0]?.map(choice => choice.label)).toEqual([
    'Full response',
    'Code block 1 (ts) — const partial = true;',
  ]);
  expect(copied).toEqual(['const partial = true;']);
  expect(notices).toEqual(['Response copied to clipboard.']);

  // Copy index 2 still reaches the older completed response.
  await routeCommand(host, '/copy 2');
  expect(copied.at(-1)).toBe('Completed earlier reply');

  // While busy/streaming, /copy must NOT promote the in-flight response over host.responseText.
  const busyCase = makeHost(
    {
      busy: () => true,
      responseText: index => (index === 1 ? 'Settled earlier reply' : undefined),
    },
    [
      {role: 'user', content: 'First prompt'},
      {role: 'assistant', content: 'Settled earlier reply'},
      {role: 'user', content: 'Streaming prompt'},
      {role: 'assistant', content: 'In-flight reply'},
    ],
  );
  const copyDef = SLASH_COMMANDS.find(cmd => cmd.command === '/copy')!;
  await sessionHandlers.copy({host: busyCase.host, def: copyDef, args: '', typed: '/copy'});
  expect(busyCase.copied).toEqual(['Settled earlier reply']);

  // Empty interrupted turns are ignored and report No response to copy when nothing else has text.
  const emptyCase = makeHost({responseText: () => undefined}, [
    {role: 'user', content: 'Prompt'},
    {
      role: 'assistant',
      content: '   \n<oai-mem-citation>\n<citation_entries>a.md</citation_entries>\n</oai-mem-citation>',
    },
  ]);
  await routeCommand(emptyCase.host, '/copy');
  expect(emptyCase.notices).toEqual(['No response to copy.']);
});
