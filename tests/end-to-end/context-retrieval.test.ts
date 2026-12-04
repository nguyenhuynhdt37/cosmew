import {expect, test} from 'bun:test';
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {estimateTextTokens} from '@cosmew/contracts';
import {NativeCommandRuntime} from '@cosmew/tools';
import {startup} from '../../apps/cli/src/bootstrap/startup';
import {tasks} from '../../scripts/bench/tasks';
import {fixtureFetch, memoryVault, type ScriptedView} from '../fixtures';

async function fixture(
  files: Record<string, string>,
  play: (context: Awaited<ReturnType<typeof openFixture>>) => Promise<void>,
) {
  const root = mkdtempSync(join(tmpdir(), 'cosmew-retrieval-fixture-'));
  try {
    const context = await openFixture(root, files);
    try {
      await play(context);
    } finally {
      await context.app.shutdownCommands();
      context.app.db.close();
    }
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
}

async function openFixture(root: string, files: Record<string, string>) {
  const workspace = join(root, 'workspace');
  mkdirSync(workspace);
  for (const [path, text] of Object.entries(files)) {
    const target = join(workspace, path);
    mkdirSync(dirname(target), {recursive: true});
    writeFileSync(target, text);
  }
  const provider = fixtureFetch();
  const app = startup(join(root, 'state'), {
    offline: true,
    fetch: provider.fetch,
    vault: memoryVault(),
    skillsHome: root,
    memoriesHome: root,
    permissions: {allow: ['Bash(bun scripts/check.ts)', 'Bash(bun test tests/public.test.ts)']},
    commands: workspaceRoot => new NativeCommandRuntime({workspaceRoot}),
  });
  app.registry.add(provider.provider('chat', {id: 'retrieval-fixture', auth: 'none'}));
  await app.accounts.add('retrieval-fixture', 'fixture', {kind: 'none'});
  const makeClient = () => {
    const client = app.createFutrynClient(workspace);
    client.setToolsEnabled(true);
    client.setPromptsAvailable(false);
    return client;
  };
  const client = makeClient();
  await client.discoverModels();
  client.selectModel('fixture-model');
  return {app, client, makeClient, provider, workspace};
}

type Client = Awaited<ReturnType<typeof openFixture>>['client'];
async function send(client: Client, prompt: string) {
  let answer = '';
  for await (const event of client.sendMessage(prompt)) {
    if (event.type === 'textDelta' && !event.source) answer += event.text;
  }
  return answer;
}

const tool = (name: string, input: unknown) => ({calls: [{name, input}]});
const answer = (value?: string) => ({text: value ? `ANSWER: ${value}` : 'MISSING'});
const outputId = (content: string) => /\[tool_output output_id=([\da-f-]+);/.exec(content)?.[1];

test('targeted search and forced range reads preserve the policy evidence while reducing request input', async () => {
  const task = tasks.find(task => task.id === 'large-capacity-policy')!;
  const path = 'src/policy.ts';
  const testPath = 'tests/public.test.ts';
  const measurements: {input: number; requests: number; ranges: string[]}[] = [];
  const flag = 'COSMEW_OPT_READ_ELISION';
  const previous = process.env[flag];
  process.env[flag] = 'on';
  try {
    for (const wideFirst of [true, false]) {
      await fixture(task.files, async ({client, provider, workspace}) => {
        client.setPermissionMode('acceptEdits');
        client.setVerificationMode('off', 'run');
        const ranges: string[] = [];
        provider.set({
          script: view => {
            const last = view.results.at(-1);
            if (!last) return tool('read', {path: wideFirst ? path : testPath});
            if (last.name === 'edit') return tool('exec_command', {cmd: 'bun test tests/public.test.ts'});
            if (last.name === 'exec_command') return /\b1 pass\b/.test(last.content) ? answer('updated') : answer();
            if (last.name === 'grep') {
              const hit = /^src\/policy\.ts:(\d+):/m.exec(last.content);
              if (!hit) return answer();
              const offset = Math.max(1, Number(hit[1]) - 1);
              return tool('read', {path, offset, limit: 3, force: last.input.pattern.startsWith('^const ')});
            }
            if (last.input.path === testPath) {
              const target = /const\s*\{\s*(\w+)\s*\}/.exec(last.content)?.[1];
              return target ? tool('grep', {path, pattern: '^export const ' + target + '\\b'}) : answer();
            }
            if (last.input.offset === undefined) return tool('read', {path: testPath});
            ranges.push(last.content.split('\n\n', 1)[0]!);
            const helper = /export const \w+ = .* => (\w+)\(/.exec(last.content)?.[1];
            if (helper) return tool('grep', {path, pattern: '^const ' + helper + '\\b'});
            const old_string = /\t(const \w+ = .* => .* < .*;)$/m.exec(last.content)?.[1];
            return old_string
              ? tool('edit', {path, old_string, new_string: old_string.replace(' < ', ' <= ')})
              : answer();
          },
        });
        expect(await send(client, task.prompt)).toEndWith('ANSWER: updated');
        expect(readFileSync(join(workspace, path), 'utf8')).toBe(
          task.files[path]!.replace('candidate < ceiling', 'candidate <= ceiling'),
        );
        expect(readFileSync(join(workspace, testPath), 'utf8')).toBe(task.files[testPath]!);
        const requests = provider.requests.filter(r => r.body?.stream);
        measurements.push({
          input: requests.reduce((total, request) => total + estimateTextTokens(JSON.stringify(request.body)), 0),
          requests: requests.length,
          ranges,
        });
      });
    }
  } finally {
    if (previous === undefined) delete process.env[flag];
    else process.env[flag] = previous;
  }
  const [wide, targeted] = measurements;
  expect(targeted!.ranges).toEqual(wide!.ranges);
  expect(targeted!.ranges).toHaveLength(2);
  expect(targeted!.input).toBeLessThan(wide!.input);
  expect(targeted!.requests).toBeLessThan(wide!.requests);
  console.info('Policy exploration wire estimates', {
    wideFirst: {input: wide!.input, requests: wide!.requests},
    targeted: {input: targeted!.input, requests: targeted!.requests},
  });
});

test('provider can recover a compatibility key beyond the first page of one line', async () => {
  const task = tasks.find(task => task.id === 'wide-line-compatibility-key')!;
  const path = Object.keys(task.files)[0]!;
  let sawClippedPreview = false;
  const columns: number[] = [];
  await fixture(task.files, async ({client, provider}) => {
    provider.set({
      script: view => {
        const last = view.results.at(-1);
        if (!last) return tool('read', {path});
        if (last.input.column === undefined) {
          sawClippedPreview = last.content.includes('[line truncated]') && !last.content.includes('compatibility-key=');
          return tool('read', {path, offset: 1, column: 1});
        }
        columns.push(last.input.column);
        const key = /compatibility-key=([\w-]+)/.exec(last.content)?.[1];
        if (key) return answer(key);
        const cursor = /continue this line with offset 1, column (\d+)/.exec(last.content)?.[1];
        return cursor ? tool('read', {path, offset: 1, column: Number(cursor)}) : answer();
      },
    });
    expect(await send(client, task.prompt)).toBe(task.readOnlyAnswer!);
    expect(sawClippedPreview).toBe(true);
    expect(columns).toEqual([1, 2001, 4001]);
  });
});

test('folded log retains the hidden catalog stamp through archive search with fewer request tokens', async () => {
  const task = tasks.find(task => task.id === 'folded-log-catalog-stamp')!;
  const flag = 'COSMEW_OPT_OUTPUT_FOLD';
  const previous = process.env[flag];
  const measurements: {input: number; previewBytes: number; requests: number; recoveredFromArchive: boolean}[] = [];
  try {
    for (const mode of ['on', 'off']) {
      process.env[flag] = mode;
      let preview = '';
      let recovered = false;
      const script = (view: ScriptedView) => {
        const last = view.results.at(-1);
        if (!last) return tool('exec_command', {cmd: 'bun scripts/check.ts'});
        const value = /sample-hot catalog stamp ([\w-]+)/.exec(last.content)?.[1];
        if (last.name === 'tool_output') {
          recovered = value !== undefined;
          return answer(value);
        }
        preview = last.content;
        if (value) return answer(value);
        const id = outputId(preview);
        return id ? tool('tool_output', {output_id: id, query: 'sample-hot catalog stamp'}) : answer();
      };
      await fixture(task.files, async ({client, provider}) => {
        provider.set({script});
        expect(await send(client, task.prompt)).toBe(task.readOnlyAnswer!);
        if (mode === 'on') {
          expect(preview).toContain('Folding:');
          expect(preview).not.toContain('sample-hot catalog stamp');
          expect(recovered).toBe(true);
        }
        const requests = provider.requests.filter(r => r.body?.stream);
        const input = requests.reduce((total, request) => total + estimateTextTokens(JSON.stringify(request.body)), 0);
        measurements.push({
          input,
          previewBytes: Buffer.byteLength(preview),
          requests: requests.length,
          recoveredFromArchive: recovered,
        });
      });
    }
  } finally {
    if (previous === undefined) delete process.env[flag];
    else process.env[flag] = previous;
  }
  expect(measurements[0]!.previewBytes).toBeLessThan(measurements[1]!.previewBytes);
  expect(measurements[0]!.input).toBeLessThan(measurements[1]!.input);
  console.info('Folded log wire estimates', {on: measurements[0], off: measurements[1]});
});

test('provider can locate an inconsistent row by paging a folded log without a search term', async () => {
  const producer = `for (let bin = 1; bin <= 320; bin++) {
  const expected = bin % 9 + 30;
  const seen = bin === 173 ? expected - 1 : expected;
  console.log('stock bin ' + bin + ' target ' + expected + ' counted ' + seen + ' from the current inventory sample');
}
`;
  let preview = '';
  const pages: {line?: number; offset?: number; query?: string}[] = [];
  await fixture({'scripts/check.ts': producer}, async ({client, provider}) => {
    provider.set({
      script: view => {
        const last = view.results.at(-1);
        if (!last) return tool('exec_command', {cmd: 'bun scripts/check.ts', max_output_tokens: 4000});
        if (last.name === 'exec_command') {
          preview = last.content;
          const id = outputId(preview);
          const range = /archive lines (\d+)–\d+/.exec(preview);
          return id && range ? tool('tool_output', {output_id: id, line: Number(range[1]), limit: 2400}) : answer();
        }
        pages.push(last.input);
        const [header, ...body] = last.content.split('\n');
        if (!header?.startsWith('{')) return answer();
        const {next_offset: next} = JSON.parse(header) as {next_offset: number | null};
        for (const row of body) {
          const measurement = /^stock bin (\d+) target (\d+) counted (\d+) /.exec(row);
          if (measurement && measurement[2] !== measurement[3]) return answer(measurement[1]);
        }
        return next === null
          ? answer()
          : tool('tool_output', {output_id: last.input.output_id, offset: next, limit: 2400});
      },
    });
    expect(
      await send(client, 'Run bun scripts/check.ts. Report which bin has a counted total different from its target.'),
    ).toBe('ANSWER: 173');
    expect(preview).toContain('archive lines');
    expect(preview).not.toContain('stock bin 173 ');
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0]?.line).toBeGreaterThan(0);
    expect(pages.every(page => page.query === undefined)).toBe(true);
  });
}, 15_000);

test('an expired archive can fall back to a source read without rerunning the producer', async () => {
  const task = tasks.find(task => task.id === 'folded-log-catalog-stamp')!;
  const path = 'catalog.txt';
  const producer = `import {appendFileSync} from 'node:fs';\nappendFileSync('producer-runs.txt', 'run\\n');\n${task.files['scripts/check.ts']}`;
  const files = {'scripts/check.ts': producer, [path]: `sample-hot catalog stamp ${task.readOnlyAnswer!.slice(8)}\n`};
  let expired = false;
  let archiveUnavailable = false;
  await fixture(files, async ({app, client, provider, workspace}) => {
    provider.set({
      script: view => {
        const last = view.results.at(-1);
        if (!last) return tool('exec_command', {cmd: 'bun scripts/check.ts', max_output_tokens: 4000});
        if (last.name === 'exec_command') {
          const id = outputId(last.content);
          if (!id || last.content.includes('sample-hot catalog stamp')) return answer();
          // Advance only the captured artifact past its lifetime in the isolated fixture store.
          expired = app.db.query('UPDATE tool_output_archive SET created = 0 WHERE id = ?').run(id).changes === 1;
          return tool('tool_output', {output_id: id, query: 'sample-hot catalog stamp'});
        }
        if (last.name === 'tool_output') {
          archiveUnavailable = last.content.includes('OUTPUT_UNAVAILABLE');
          return archiveUnavailable ? tool('read', {path}) : answer();
        }
        return answer(/sample-hot catalog stamp ([\w-]+)/.exec(last.content)?.[1]);
      },
    });
    const prompt =
      'Run bun scripts/check.ts and find the stamp for sample-hot. If the archive is unavailable, read catalog.txt.';
    expect(await send(client, prompt)).toBe(task.readOnlyAnswer!);
    expect(expired).toBe(true);
    expect(archiveUnavailable).toBe(true);
    expect(readFileSync(join(workspace, 'producer-runs.txt'), 'utf8')).toBe('run\n');
  });
});

test('a resumed turn can reread the live file referenced in the earlier turn', async () => {
  const path = 'notes.txt';
  const previous = 'current-key=ochre-v1';
  const current = 'current-key=saffron-v2';
  await fixture({[path]: `Release notes\n${previous}\n`}, async ({client, provider, makeClient, workspace}) => {
    provider.set({script: () => ({text: 'I have the reference.'})});
    await send(client, 'Use @notes.txt:2 as the release reference. Acknowledge without quoting its contents.');
    expect(JSON.stringify(provider.requests.at(-1)?.body)).toContain(previous);
    writeFileSync(join(workspace, path), `Release notes\n${current}\n`);
    const resumed = makeClient();
    resumed.resumeSession(client.activeSession()!.id);
    let usedPreviousReference = false;
    let oldExcerptResent = false;
    provider.set({
      script: view => {
        const last = view.results.at(-1);
        if (last) return answer(/current-key=([\w-]+)/.exec(last.content)?.[1]);
        const transcript = JSON.stringify(provider.requests.at(-1)?.body.messages);
        const reference = /@([^\s"]+):(\d+)/.exec(transcript);
        usedPreviousReference = !!reference;
        oldExcerptResent = transcript.includes(previous);
        return reference ? tool('read', {path: reference[1], offset: Number(reference[2]), limit: 1}) : answer();
      },
    });
    expect(await send(resumed, 'Report the current key from the earlier release reference.')).toBe(
      'ANSWER: saffron-v2',
    );
    expect(usedPreviousReference).toBe(true);
    expect(oldExcerptResent).toBe(false);
  });
});

test('a resumed turn can reload the current skill named in the previous turn', async () => {
  const name = 'release-rules';
  const path = `.cosmew/skills/${name}/SKILL.md`;
  const skill = (profile: string) =>
    `---\nname: ${name}\ndescription: Release procedure\n---\nrelease-profile=${profile}\n`;
  await fixture({[path]: skill('fern-v1')}, async ({client, provider, makeClient, workspace}) => {
    provider.set({script: () => ({text: 'I have the release guidance.'})});
    await send(client, `Use $${name} for my next question. Acknowledge without quoting the profile.`);
    expect(JSON.stringify(provider.requests.at(-1)?.body)).toContain('release-profile=fern-v1');
    writeFileSync(join(workspace, path), skill('river-v2'));
    const resumed = makeClient();
    resumed.resumeSession(client.activeSession()!.id);
    let previousBodyResent = false;
    let reloadedSkill: unknown;
    let skillResult: string | undefined;
    provider.set({
      script: view => {
        const last = view.results.at(-1);
        if (last) {
          reloadedSkill = last.input.name;
          skillResult = last.content;
          return answer(/release-profile=([\w-]+)/.exec(last.content)?.[1]);
        }
        const messages = provider.requests.at(-1)?.body.messages as {role: string; content?: string}[];
        previousBodyResent = JSON.stringify(messages).includes('release-profile=fern-v1');
        const priorUser = messages.find(message => message.role === 'user' && message.content?.startsWith('Use $'));
        const reference = /\$([\w-]+)/.exec(priorUser?.content ?? '')?.[1];
        return reference ? tool('skill', {name: reference}) : answer();
      },
    });
    const result = await send(resumed, 'Report the current release profile from the skill I named.');
    expect(previousBodyResent).toBe(false);
    expect(reloadedSkill).toBe(name);
    expect(skillResult).toContain('release-profile=river-v2');
    expect(result).toBe('ANSWER: river-v2');
  });
});
