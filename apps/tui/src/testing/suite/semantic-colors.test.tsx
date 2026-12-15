/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import type {JSX} from '@opentui/solid';
import {ThemeEngine} from '../../theme/engine';
import {contrastRatio} from '../../theme/presets';
import {createClientFixture} from '../client-fixture';
import {renderSolid} from '../render-solid';
import {Composer} from '../../features/composer/main';
import {SettingsDialog} from '../../features/settings/main';
import {ThemesDialog} from '../../features/themes/main';
import {TranscriptItem} from '../../features/transcript/item/main';
import {Welcome} from '../../features/welcome/main';
import {ComposerFooter} from '../../features/composer/status/footer';
import {PermissionRequestDialog} from '../../features/permissions/main';
import {StartupGate, useStartupGate} from '../../features/startup-gate/main';
import {QuestionDialog} from '../../features/question/main';
import {HelpDialog} from '../../features/help/main';
import {RewindDialog} from '../../features/rewind/main';
import {Box, Text} from '../../ui/primitives/primitives';
import {Markdown} from '../../ui/content/markdown/main';
import {Spinner} from '../../ui/feedback/spinner';
import {Diff} from '../../ui/content/diff';
import {ListPicker} from '../../ui/input/list-picker';
import {Notices} from '../../ui/feedback/notices';

const hex = (color: {toInts(): number[]}) =>
  '#' +
  color
    .toInts()
    .slice(0, 3)
    .map(value => value.toString(16).padStart(2, '0'))
    .join('');

/** Inspect painted native cells directly: ANSI escape serialization is not a renderer contract. */
async function frame(engine: ThemeEngine, content: () => JSX.Element, client = createClientFixture().client) {
  const view = await renderSolid(content, {themeEngine: engine, client, width: 100, rows: 100});
  const lines = view.captureSpans().lines;
  const cells = lines.flatMap(line => [
    ...line.spans.flatMap(span => Array.from(span.text, char => ({char, fg: hex(span.fg), bg: hex(span.bg)}))),
    {char: '\n', fg: '', bg: ''},
  ]);
  const text = cells.map(cell => cell.char).join('');
  await view.unmount();
  return {
    text,
    colors: (kind: 'fg' | 'bg') => new Set(cells.map(cell => cell[kind])),
    paint(needle: string, color: string, kind: 'fg' | 'bg' = 'fg') {
      const starts = Array.from(
        text.matchAll(new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')),
        match => match.index!,
      );
      expect(starts.length, `${JSON.stringify(needle)} in native frame`).toBeGreaterThan(0);
      expect(
        starts.some(at => {
          const colored = cells
            .slice(
              Array.from(text.slice(0, at)).length,
              Array.from(text.slice(0, at)).length + Array.from(needle).length,
            )
            .filter(cell => cell.char.trim());
          return colored.length > 0 && colored.every(cell => cell[kind] === color.toLowerCase());
        }),
        `${needle}: ${kind}=${color}`,
      ).toBe(true);
    },
  };
}

test.each(['light', 'github-light'])(
  '%s paints unstyled picker headings and notice text with its foreground',
  async id => {
    const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}});
    await theme.setTheme(id);
    const tokens = theme.getActiveTokens();
    const painted = await frame(theme, () => (
      <Box flexDirection="column" backgroundColor={tokens.background}>
        <ListPicker heading="Available actions" items={[{id: 'one', label: 'First action'}]} onSelect={() => {}} />
        <Notices notices={[{id: 'done', text: 'Task completed', severity: 'success'}]} />
        <Text color={tokens.info}>
          Message with <Text bold>emphasis</Text>
        </Text>
      </Box>
    ));
    painted.paint('Available actions', tokens.background, 'bg');
    painted.paint('Available actions', tokens.foreground);
    painted.paint('Task completed', tokens.foreground);
    painted.paint('✓', tokens.success);
    painted.paint('Message with emphasis', tokens.info);
  },
);

for (const mode of ['dark', 'light'] as const) {
  test(`${mode} composer retains measured rule, mode, shell and selection roles`, async () => {
    const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: mode === 'dark'});
    await theme.setTheme(mode);
    const tokens = theme.getActiveTokens();
    const rule = mode === 'dark' ? '#81a2be' : '#3465a4';
    const muted = mode === 'dark' ? '#a9abae' : '#6e7171';
    const selection = mode === 'dark' ? '#8abeb7' : '#05727e';
    const idle = await frame(theme, () => <Composer width={100} onSubmit={() => {}} />);
    idle.paint('─', rule);
    idle.paint('⏸ manual mode on', muted);
    const plan = await frame(theme, () => <ComposerFooter mode="plan" width={100} />);
    plan.paint('⏸ plan mode on', selection);
    const accept = await frame(theme, () => <ComposerFooter mode="acceptEdits" width={100} />);
    accept.paint('⏵⏵ accept edits on', tokens.warning);
    const bash = await frame(theme, () => <Composer width={100} initialValue="!echo hi" onSubmit={() => {}} />);
    bash.paint('! ', mode === 'dark' ? '#cb9faf' : '#80586b');
    bash.paint('echo hi', tokens.foreground);
    const slash = await frame(theme, () => <Composer width={100} initialValue="/mo" onSubmit={() => {}} />);
    slash.paint('/mo', tokens.syntaxFunction);
    const busy = await frame(theme, () => <Composer width={100} busy onSubmit={() => {}} />);
    busy.paint('❯', muted);
  });

  for (const variant of ['default', 'ansi', 'custom-palette', 'plain-code', 'no-color'] as const)
    test(`${mode} ${variant} native semantic colors preserve commands, thinking, prose and code`, async () => {
      const theme = new ThemeEngine({
        env: {FORCE_COLOR: '3', NO_COLOR: variant === 'no-color' ? '1' : ''},
        systemDarkPreference: mode === 'dark',
      });
      await theme.setTheme(
        variant === 'ansi'
          ? `${mode}-ansi`
          : variant === 'custom-palette'
            ? mode === 'light'
              ? 'github-light'
              : 'github-dark-dimmed'
            : mode,
      );
      if (variant === 'plain-code') await theme.updateAppearance({syntaxHighlighting: false});
      const tokens = theme.getActiveTokens();
      const shell = {id: 'shell-0', name: 'exec_command', input: {cmd: 'echo "$HOME"\nprintf "hello"'}};
      const user = await frame(theme, () => (
        <TranscriptItem item={{id: 'user', role: 'user', content: '/config syntaxHighlighting=true'}} />
      ));
      const assistant = await frame(theme, () => (
        <TranscriptItem
          detailed
          item={{
            id: 'assistant',
            role: 'assistant',
            reasoning: 'Reasoning detail',
            content: 'Assistant reply',
            toolCalls: [shell],
            toolResults: [{name: shell.name, callId: shell.id, status: 'ok', content: 'Command output'}],
          }}
        />
      ));
      const thinking = await frame(theme, () => (
        <Spinner thinking verb="Thinking" elapsedMs={4000} effort="medium" animate={false} />
      ));
      const prose = await frame(theme, () => (
        <Markdown text={'# Heading\n\n**Important** `inlineCode` and [Link](https://example.com)'} />
      ));
      const code = await frame(theme, () => (
        <Markdown
          text={
            '```sh\necho "$HOME" # note\n```\n\n```toml\nkey = true\ncount = 42\n```\n\n```js\n/* first\nsecond */\n```'
          }
        />
      ));
      const settings = await frame(theme, () => <SettingsDialog width={100} />);
      const preview = await frame(theme, () => <ThemesDialog width={100} />);
      for (const [value, text] of [
        [user, '/config'],
        [assistant, 'Reasoning detail'],
        [thinking, '✻ Thinking'],
        [settings, 'Workspace'],
        [code, '# note'],
      ] as const)
        expect(value.text).toContain(text);
      if (variant === 'no-color') {
        expect(theme.colorCapability).toBe('none');
        return;
      }
      user.paint('/config', tokens.syntaxFunction);
      assistant.paint('✻ Thinking', tokens.syntaxKeyword);
      assistant.paint('Reasoning detail', tokens.foregroundMuted);
      if (variant !== 'plain-code') assistant.paint('echo', tokens.syntaxFunction);
      assistant.paint('Command output', tokens.foregroundMuted);
      thinking.paint('✻ Thinking', tokens.syntaxKeyword);
      thinking.paint('thinking with medium effort', tokens.syntaxKeyword);
      prose.paint('Heading', tokens.markdownHeading);
      prose.paint('inlineCode', tokens.markdownCode);
      prose.paint('Link', tokens.info);
      settings.paint('/fixture', tokens.syntaxFunction);
      preview.paint('/config', tokens.syntaxFunction);
      preview.paint('✻ Thinking', tokens.syntaxKeyword);
      preview.paint('! Warning', tokens.warning);
      if (variant !== 'plain-code') preview.paint('echo', tokens.syntaxFunction);
      if (variant === 'plain-code') code.paint('echo "$HOME" # note', tokens.foreground);
      else {
        code.paint('echo', tokens.syntaxFunction);
        code.paint('$HOME', tokens.syntaxKeyword);
        code.paint('# note', tokens.syntaxComment);
        code.paint('second */', tokens.syntaxComment);
        code.paint('key', tokens.syntaxFunction);
        code.paint('true', tokens.syntaxKeyword);
        code.paint('42', tokens.info);
      }
      if (variant === 'ansi') {
        const active = [tokens.markdownHeading, tokens.markdownCode, tokens.syntaxKeyword, tokens.syntaxFunction];
        expect(new Set(active).size).toBe(active.length);
        for (const color of active) expect(contrastRatio(color, tokens.background)).toBeGreaterThanOrEqual(4.5);
      }
      if (variant === 'custom-palette') {
        expect(preview.text).toContain(mode === 'light' ? 'Preview · Light default' : 'Preview · Dark dimmed');
        expect(preview.colors('bg')).toContain(tokens.background.toLowerCase());
      }
    });
}

test('native dialogs, panels, statuses and backgrounds retain the measured dark roles', async () => {
  const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: true});
  await theme.setTheme('dark');
  const {client} = createClientFixture();
  client.setUserInputAvailable(true);
  const questionTask = client.askUser([
    {id: 'c', header: 'Color', question: 'Which color?', options: [{label: 'Red', description: 'warm'}]},
  ]);
  const request = client.enqueuePermissionRequest({
    capability: 'fs.write',
    action: 'edit',
    target: 'a.txt',
    reason: 'Edit',
    decisions: ['once'],
    diffPreview: '--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n-hello\n+HELLO\n world',
  });
  const trust = await frame(
    theme,
    () => {
      const state = useStartupGate({onReady() {}, onExit() {}});
      return <StartupGate state={state} width={100} />;
    },
    client,
  );
  trust.paint('─', '#dfc290');
  trust.paint('❯ No, exit', '#8abeb7');
  trust.paint('Cosmew remembers workspace consent', '#a9abae');
  trust.paint('choose · Enter confirm · Esc exit', '#a9abae');
  const permission = await frame(
    theme,
    () => <PermissionRequestDialog request={request} width={100} onDenied={() => {}} />,
    client,
  );
  permission.paint('─', '#81a2be');
  permission.paint('Edit file', '#81a2be');
  permission.paint('a.txt', '#afb8d4');
  permission.paint('❯', '#8abeb7');
  permission.paint('Esc to cancel · Tab to amend', '#a9abae');
  expect(permission.colors('bg')).toContain('#3a403b');
  expect(permission.colors('bg')).toContain('#423b3c');
  const question = await frame(theme, () => <QuestionDialog width={100} />, client);
  question.paint('─', '#a9abae');
  question.paint('2. Type something.', '#a9abae');
  question.paint('❯', '#8abeb7');
  const help = await frame(theme, () => <HelpDialog width={100} />, client);
  help.paint('▔', '#81a2be');
  help.paint('↑/↓/PgUp/PgDn scroll · ←/→ tabs · Esc close', '#a9abae');
  const settings = await frame(theme, () => <SettingsDialog width={100} />, client);
  settings.paint('▔', '#81a2be');
  settings.paint('╭', '#8abeb7');
  const rewind = await frame(theme, () => <RewindDialog width={100} />, client);
  rewind.paint('▔', '#81a2be');
  rewind.paint('Enter review restore options · Esc cancel', '#a9abae');
  const welcome = await frame(theme, () => <Welcome status={client.status()} />, client);
  welcome.paint('█▄   ▄█', '#d7a38d');
  expect(welcome.colors('fg')).toContain('#a9abae');
  const picker = await frame(theme, () => (
    <ListPicker items={[{id: 'selected', label: 'Selected'}]} onSelect={() => {}} />
  ));
  picker.paint('Selected', '#8abeb7');
  const diff = await frame(theme, () => <Diff diff={'@@ -1 +1 @@\n-old\n+new'} />);
  expect(diff.colors('bg')).toContain('#3a403b');
  expect(diff.colors('bg')).toContain('#423b3c');
  const user = await frame(theme, () => <TranscriptItem item={{id: 'u', role: 'user', content: 'prompt'}} />);
  user.paint('prompt', '#353940', 'bg');
  const modes = await frame(theme, () => (
    <>
      {(['acceptEdits', 'plan', 'bypassPermissions'] as const).map(mode => (
        <ComposerFooter mode={mode} width={80} />
      ))}
    </>
  ));
  for (const color of ['#dfc290', '#8abeb7', '#d8a7af']) expect(modes.colors('fg')).toContain(color);
  const activity = await frame(theme, () => (
    <Notices
      notices={[
        {id: 'ok', text: 'Done', kind: 'event', ok: true},
        {id: 'bad', text: 'Failed', kind: 'event', ok: false},
        {id: 'warning', text: '⚠ Warning'},
      ]}
    />
  ));
  for (const color of ['#a7c9ab', '#d8a7af', '#dfc290']) expect(activity.colors('fg')).toContain(color);
  await questionTask;
});

for (const [force, capability] of [
  ['1', '16'],
  ['2', '256'],
  ['3', 'truecolor'],
  ['0', 'none'],
] as const) {
  test(`notice severity remains distinct with ${capability} color`, async () => {
    const theme = new ThemeEngine({env: {FORCE_COLOR: force}});
    const notices = await frame(theme, () => (
      <Notices
        notices={[
          {id: 'i', text: 'Task started', severity: 'info'},
          {id: 's', text: 'Task completed', severity: 'success'},
          {id: 'w', text: 'Task paused', severity: 'warning'},
          {id: 'e', text: 'Task failed', severity: 'error'},
        ]}
      />
    ));
    expect(theme.colorCapability).toBe(capability);
    for (const line of ['ℹ Task started', '✓ Task completed', '⚠ Task paused', '✕ Task failed'])
      expect(notices.text).toContain(line);
    const colors = notices.colors('fg');
    colors.delete('');
    if (capability === 'none') expect(colors.size).toBe(1);
    else expect(colors.size).toBeGreaterThanOrEqual(4);
  });

  test(`compact sandbox review remains legible with ${capability} color`, async () => {
    const theme = new ThemeEngine({env: {FORCE_COLOR: force}});
    const {client} = createClientFixture();
    const request = client.enqueuePermissionRequest({
      capability: 'process.execute',
      action: 'Run without sandbox',
      target: 'bun test apps',
      commandSandbox: 'escape',
      reason: 'Run a host diagnostic',
      review: {cwd: '/fixture', justification: 'Run a host diagnostic'},
      decisions: ['once', 'session'],
    });
    const view = await renderSolid(() => <PermissionRequestDialog request={request} width={40} />, {
      themeEngine: theme,
      client,
      width: 40,
      rows: 15,
    });
    try {
      expect(theme.colorCapability).toBe(capability);
      expect(view.frame()).toMatch(/NO SANDBOX[\s\S]*bun test apps[\s\S]*Run a host diagnostic[\s\S]*❯ 3\. No/);
      await view.press('\x1b');
      expect(client.listPermissions()[0]?.status).toBe('denied');
    } finally {
      await view.unmount();
    }
  });
}
