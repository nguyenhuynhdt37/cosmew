/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';
import {createElement} from 'react';
import {ScrollBoxRenderable, type Renderable} from '@opentui/core';
import {renderSolid} from '../../testing/render-solid';
import {renderInk, settle} from '../../../ink/testing';
import {Box as InkBox} from '../../../ink/render';
import {CodeBlock as InkCodeBlock} from '../../../ink/ui/code-block';
import {Markdown as InkMarkdown} from '../../../ink/ui/markdown';
import {CodeBlock, Markdown} from '../../ui';
import {ScrollCoordinates} from '../../ui/windowed-rows';
import {ThemeEngine} from '../../../theme/theme';
import {TranscriptViewport} from './viewport';
const descendants = (node: Renderable): Renderable[] => [node, ...node.getChildren().flatMap(descendants)];
const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(row => row.trimEnd())
    .join('\n')
    .trimEnd();

for (const language of ['ts', 'diff'])
  test(`finished 1500-line ${language} fence keeps its full height with bounded native rows`, async () => {
    const source =
      (language === 'diff' ? '@@ -0,0 +1,1500 @@\n' : '') +
      Array.from({length: 1500}, (_, i) => `${language === 'diff' ? '+' : ''}const row${i} = ${i};`).join('\n');
    const view = await renderSolid(
      () => (
        <TranscriptViewport
          items={[{id: 'fence', role: 'assistant', content: `\`\`\`${language}\n${source}\n\`\`\``}]}
          width={80}
          rows={24}
          detailed
          animate={false}
        />
      ),
      {width: 80, rows: 24},
    );
    try {
      const scroll = descendants(view.renderer.root).find(
        node => node instanceof ScrollBoxRenderable,
      ) as ScrollBoxRenderable;
      expect(scroll.scrollHeight).toBeGreaterThan(1500);
      expect(view.frame()).toContain('row1499');
      expect(descendants(view.renderer.root).length).toBeLessThan(200);
      await view.press('g');
      expect(view.frame()).toContain('row0');
      expect(view.frame()).not.toContain('row1499');
      expect(descendants(view.renderer.root).length).toBeLessThan(200);
      await view.press('G');
      expect(view.frame()).toContain('row1499');
    } finally {
      await view.unmount();
    }
  });

for (const width of [40, 80, 120])
  for (const kind of ['code', 'diff'] as const)
    test(`standalone ${kind} retains Ink wrapping and line numbers at ${width} columns`, async () => {
      const code = 'const first = 1;\n// ' + 'long source text with words '.repeat(6) + '\nconst last = "end";';
      const markdown =
        '```diff\n@@ -1,2 +1,2 @@\n-' + 'old source '.repeat(12) + '\n+' + 'new source '.repeat(12) + '\n```';
      const ink = renderInk(
        createElement(
          InkBox,
          {width, flexDirection: 'column'},
          kind === 'code'
            ? createElement(InkCodeBlock, {code, language: 'ts', width, lineNumbers: true})
            : createElement(InkMarkdown, {text: markdown, width}),
        ),
      );
      const native = await renderSolid(
        () =>
          kind === 'code' ? (
            <CodeBlock code={code} language="ts" width={width} lineNumbers />
          ) : (
            <Markdown text={markdown} width={width} />
          ),
        {width, rows: 40},
      );
      try {
        await settle();
        expect(native.frame()).toBe(normalize(ink.lastFrame() ?? ''));
      } finally {
        ink.unmount();
        await native.unmount();
      }
    });

for (const language of ['ts', 'diff'])
  test(`a long ${language} source line reserves wrapped physical rows and reaches both ends`, async () => {
    const source = `${language === 'diff' ? '@@ -0,0 +1 @@\n+' : ''}HEAD_${'x'.repeat(12000)} ENDTAIL`;
    const view = await renderSolid(
      () => (
        <TranscriptViewport
          items={[{id: 'wide', role: 'assistant', content: `\`\`\`${language}\n${source}\n\`\`\``}]}
          width={40}
          rows={16}
          detailed
          animate={false}
        />
      ),
      {width: 40, rows: 16},
    );
    try {
      const scroll = descendants(view.renderer.root).find(
        node => node instanceof ScrollBoxRenderable,
      ) as ScrollBoxRenderable;
      expect(scroll.scrollHeight).toBeGreaterThan(300);
      expect(view.frame()).toContain('ENDTAIL');
      expect(descendants(view.renderer.root).length).toBeLessThan(150);
      await view.press('g');
      expect(view.frame()).toContain('HEAD_');
      expect(view.frame()).not.toContain('ENDTAIL');
      await view.press('G');
      expect(view.frame()).toContain('ENDTAIL');
    } finally {
      await view.unmount();
    }
  });

for (const width of [40, 80, 120])
  test(`windowed code preserves Ink's wrapping and hanging numbered gutter at ${width} columns`, async () => {
    const code = 'const first = 1;\n// ' + 'long source text with words '.repeat(6) + '\nconst last = "end";';
    const ink = renderInk(
      createElement(
        InkBox,
        {width, flexDirection: 'column'},
        createElement(InkCodeBlock, {code, language: 'ts', width, lineNumbers: true}),
      ),
    );
    const native = await renderSolid(
      () => (
        <ScrollCoordinates.Provider value={{topRow: () => 0, viewRows: () => 100, content: () => ({y: 0})}}>
          <CodeBlock code={code} language="ts" width={width} lineNumbers />
        </ScrollCoordinates.Provider>
      ),
      {width, rows: 40},
    );
    try {
      await settle();
      expect(native.frame()).toBe(normalize(ink.lastFrame() ?? ''));
    } finally {
      ink.unmount();
      await native.unmount();
    }
  });

for (const dark of [true, false])
  test(`windowed code retains syntax token colors in ${dark ? 'dark' : 'light'} mode`, async () => {
    const engine = new ThemeEngine({env: {FORCE_COLOR: '3'}, systemDarkPreference: dark});
    await engine.initialize();
    const code = '/* comment starts ' + 'inside '.repeat(20) + '\ncomment ends */\nconst value = "string";';
    const standalone = await renderSolid(() => <CodeBlock code={code} language="ts" width={40} />, {
      width: 40,
      themeEngine: engine,
    });
    const windowed = await renderSolid(
      () => (
        <ScrollCoordinates.Provider value={{topRow: () => 0, viewRows: () => 40, content: () => ({y: 0})}}>
          <CodeBlock code={code} language="ts" width={40} />
        </ScrollCoordinates.Provider>
      ),
      {width: 40, themeEngine: engine},
    );
    const cells = (view: typeof standalone) =>
      view
        .captureSpans()
        .lines.flatMap(line => line.spans.flatMap(span => Array.from(span.text, text => [text, span.fg.toInts()])));
    try {
      expect(windowed.frame()).toBe(standalone.frame());
      expect(cells(windowed)).toEqual(cells(standalone));
      const colors = windowed.captureSpans().lines.flatMap(line =>
        line.spans.map(span =>
          span.fg
            .toInts()
            .slice(0, 3)
            .map(value => value.toString(16).padStart(2, '0'))
            .join(''),
        ),
      );
      expect(colors).toContain(engine.getActiveTokens().syntaxKeyword.slice(1).toLowerCase());
      expect(colors).toContain(engine.getActiveTokens().syntaxString.slice(1).toLowerCase());
      expect(colors).toContain(engine.getActiveTokens().syntaxComment.slice(1).toLowerCase());
    } finally {
      await standalone.unmount();
      await windowed.unmount();
    }
  });
