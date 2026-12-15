/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {RGBA, TextAttributes, type CapturedSpan} from '@opentui/core';
import {ThemeEngine} from '../../theme/engine';
import {mixHex} from '../../theme/presets';
import {Box} from '../../ui/primitives/primitives';
import {DiffView} from '../../ui/content/diff';
import {renderSolid} from '../../testing/render-solid';
import {DiffFileRow, DiffFileGroup} from './views/file-list';
import {DiffSidePanel} from './panel/main';
import {ToolDiff} from './views/tool-diff';
const file = {path: 'src/example.ts', status: 'modified' as const, additions: 2, deletions: 1, lines: []};
const diff = '@@ -1,2 +1,2 @@\n-const old = "old";\n+const next = "new";\n context';
const hasColor = (spans: CapturedSpan[], text: string, hex: string, background = false) =>
  spans.some(span => span.text.includes(text) && (background ? span.bg : span.fg).equals(RGBA.fromHex(hex)));
for (const mode of ['dark', 'light'] as const) {
  test(`${mode} file rows preserve status, path, stats and selection colors`, async () => {
    const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: mode === 'dark'});
    await theme.setTheme(mode);
    const t = theme.getActiveTokens();
    const view = await renderSolid(
      () => (
        <Box flexDirection="column">
          <DiffFileRow file={file} width={60} selected />
          {(['added', 'deleted', 'renamed', 'untracked'] as const).map(status => (
            <DiffFileRow file={{...file, path: `src/${status}.ts`, status}} width={60} />
          ))}
          <DiffFileGroup count={14} hidden={false} onToggle={() => {}} />
        </Box>
      ),
      {themeEngine: theme, width: 60, rows: 15},
    );
    try {
      const rows = view.captureSpans().lines.map(line => line.spans);
      // Native captures resolved inverse colors for the selected pointer.
      expect(hasColor(rows[0]!, '❯ ', t.info, true)).toBe(true);
      expect(hasColor(rows[0]!, 'M ', t.warning), 'status').toBe(true);
      expect(hasColor(rows[0]!, 'src/', t.foregroundSubtle), 'directory').toBe(true);
      expect(hasColor(rows[0]!, 'example.ts', t.foreground), 'filename').toBe(true);
      expect(rows[0]!.some(s => s.text.includes('example.ts') && !!(s.attributes & TextAttributes.BOLD))).toBe(true);
      expect(hasColor(rows[0]!, '+2', t.diffAdded)).toBe(true);
      expect(hasColor(rows[0]!, '-1', t.diffRemoved)).toBe(true);
      expect(hasColor(rows[0]!, 'M ', mixHex(t.selection, t.info, 0.18), true), 'selection tint').toBe(true);
      expect(hasColor(rows[1]!, 'A ', t.diffAdded)).toBe(true);
      expect(hasColor(rows[2]!, 'D ', t.diffRemoved)).toBe(true);
      for (const at of [3, 4])
        expect(rows[at]!.some(s => s.fg.equals(RGBA.fromHex(t.info)) && !!(s.attributes & TextAttributes.DIM))).toBe(
          true,
        );
      expect(rows[5]!.some(s => s.text.includes('tests/generated') && !!(s.attributes & TextAttributes.ITALIC))).toBe(
        true,
      );
    } finally {
      await view.unmount();
    }
  });
  test(`${mode} body paints tints, gutters, hunk headings and optional syntax`, async () => {
    const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: mode === 'dark'});
    await theme.setTheme(mode);
    const t = theme.getActiveTokens();
    const view = await renderSolid(() => <DiffView diff={diff} width={60} language="typescript" showHunks />, {
      themeEngine: theme,
      width: 60,
      rows: 15,
    });
    try {
      const rows = () => view.captureSpans().lines.map(line => line.spans);
      expect(hasColor(rows()[0]!, '@@', mixHex(t.syntaxFunction, t.diffAdded, 0.25))).toBe(true);
      for (const [at, change, sign] of [
        [1, t.diffRemoved, '-'],
        [2, t.diffAdded, '+'],
      ] as const) {
        expect(hasColor(rows()[at]!, sign, change)).toBe(true);
        expect(
          hasColor(rows()[at]!, 'const', mixHex(t.backgroundPanel, change, mode === 'light' ? 0.12 : 0.16), true),
        ).toBe(true);
        expect(hasColor(rows()[at]!, ' 1 ', t.foregroundSubtle)).toBe(true);
        expect(hasColor(rows()[at]!, 'const', t.syntaxKeyword)).toBe(true);
      }
      expect(hasColor(rows()[2]!, '"new"', t.syntaxString)).toBe(true);
      expect(hasColor(rows()[3]!, 'context', t.diffContext)).toBe(true);
      await theme.updateAppearance({syntaxHighlighting: false});
      await view.flush();
      expect(hasColor(rows()[2]!, 'const', t.syntaxKeyword)).toBe(false);
      expect(hasColor(rows()[2]!, 'const next = "new";', t.foreground)).toBe(true);
    } finally {
      await view.unmount();
    }
  });
  test(`${mode} tool and panel share change tints and the panel background follows the theme`, async () => {
    const theme = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: mode === 'dark'});
    await theme.setTheme(mode);
    const t = theme.getActiveTokens();
    const report = {
      workspace: '/w',
      gitAvailable: true,
      totalAdditions: 1,
      totalDeletions: 1,
      files: [
        {
          ...file,
          lines: [
            {type: 'del' as const, oldLine: 1, newLine: null, content: 'old'},
            {type: 'add' as const, oldLine: null, newLine: 1, content: 'new'},
          ],
        },
      ],
    };
    const result = {
      callId: 'x',
      name: 'edit',
      status: 'ok' as const,
      content: JSON.stringify({changes: [{path: 'a.ts', action: 'update', diff: '@@ -1 +1 @@\n-old\n+new'}]}),
    };
    const view = await renderSolid(
      () => (
        <Box flexDirection="column">
          <ToolDiff result={result} width={54} />
          <DiffSidePanel report={report} height={24} />
        </Box>
      ),
      {themeEngine: theme, width: 54, rows: 30},
    );
    try {
      const rows = view.captureSpans().lines;
      const toolRows = rows.slice(0, 2).flatMap(row => row.spans);
      const panelRows = rows.slice(2).flatMap(row => row.spans);
      expect(hasColor(panelRows, 'source:', t.backgroundPanel, true)).toBe(true);
      for (const token of ['diffAdded', 'diffRemoved'] as const) {
        const tint = mixHex(t.backgroundPanel, t[token], mode === 'light' ? 0.12 : 0.16);
        expect(hasColor(toolRows, token === 'diffAdded' ? 'new' : 'old', tint, true)).toBe(true);
        expect(hasColor(panelRows, token === 'diffAdded' ? 'new' : 'old', tint, true)).toBe(true);
      }
    } finally {
      await view.unmount();
    }
  });
}
test('colorblind and ANSI themes retain distinct markers and whole-row selection inversion', async () => {
  for (const name of ['github-dark-colorblind', 'dark-ansi']) {
    const theme = new ThemeEngine({env: {FORCE_COLOR: name === 'dark-ansi' ? '1' : '3'}, systemDarkPreference: true});
    await theme.setTheme(name);
    const view = await renderSolid(
      () => (
        <Box flexDirection="column">
          <DiffFileRow file={file} width={60} selected />
          <DiffFileRow file={{...file, status: 'added'}} width={60} />
          <DiffFileRow file={{...file, status: 'deleted'}} width={60} />
        </Box>
      ),
      {themeEngine: theme, width: 60, rows: 5},
    );
    try {
      const rows = view.captureSpans().lines;
      const add = rows[1]!.spans.find(s => s.text.includes('A '))!;
      const del = rows[2]!.spans.find(s => s.text.includes('D '))!;
      expect(add.fg.equals(del.fg)).toBe(false);
      if (name === 'dark-ansi')
        expect(rows[0]!.spans.filter(s => s.text.trim()).every(s => !!(s.attributes & TextAttributes.INVERSE))).toBe(
          true,
        );
    } finally {
      await view.unmount();
    }
  }
});
