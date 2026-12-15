/** @jsxImportSource @opentui/solid */
import {expect, spyOn, test} from 'bun:test';
import {resolveRenderLib, type Renderable} from '@opentui/core';
import {createSignal} from 'solid-js';
import {Transcript} from '../../features/transcript/main';
import type {TranscriptItem} from '../../features/transcript/model';
import {renderSolid} from '../render-solid';

const descendants = (node: Renderable): Renderable[] => [node, ...node.getChildren().flatMap(descendants)];

for (const markdown of [false, true])
  test(`200 mounted items measure only the changed tail across 50 frames (Markdown: ${markdown})`, async () => {
    let calls = 0;
    const lib = resolveRenderLib();
    const original = lib.sceneSetMeasure;
    const install = spyOn(lib, 'sceneSetMeasure').mockImplementation(function (context, node, measure) {
      return original.call(
        lib,
        context,
        node,
        measure &&
          ((...args) => {
            calls++;
            return measure(...args);
          }),
      );
    });
    const history: TranscriptItem[] = Array.from({length: 199}, (_, at) => ({
      id: `fixed-${at}`,
      role: 'assistant',
      content: markdown ? `## Completed ${at}\n\nA **styled** message with \`code\`.` : `Completed message ${at}`,
    }));
    const [tail, setTail] = createSignal(
      (markdown ? Array.from({length: 50}, (_, at) => `Completed paragraph ${at}\n\n`).join('') : '') + 'Live',
    );
    const view = await renderSolid(
      () => (
        <Transcript
          items={[...history, {id: 'tail', role: 'assistant', content: tail(), streaming: true}]}
          width={120}
          animate={false}
          showSpinner={false}
        />
      ),
      {width: 120, rows: 40},
    );
    try {
      expect(descendants(view.renderer.root).filter(node => node.id.startsWith('transcript-item:'))).toHaveLength(200);
      const lifecycle = descendants(view.renderer.root).map(node => spyOn(node, '_runLifecyclePass'));
      const layouts = spyOn(lib, 'sceneGetLayout');
      const counts: number[] = [];
      const visits: number[] = [];
      const reads: number[] = [];
      for (let at = 0; at < 50; at++) {
        calls = 0;
        layouts.mockClear();
        for (const visit of lifecycle) visit.mockClear();
        setTail(text => text + ' x');
        await view.flush();
        counts.push(calls);
        visits.push(lifecycle.reduce((sum, visit) => sum + visit.mock.calls.length, 0));
        reads.push(layouts.mock.calls.length);
      }
      console.log(
        `Phase P3 measures: ${Math.min(...counts)}..${Math.max(...counts)}/frame; total ${counts.reduce((a, b) => a + b, 0)} / 50 deltas / 200 mounted items`,
      );
      console.log(
        `Phase P3 lifecycle: ${Math.min(...visits)}..${Math.max(...visits)}/frame; layout reads ${Math.min(...reads)}..${Math.max(...reads)}/frame`,
      );
      layouts.mockRestore();
      for (const visit of lifecycle) visit.mockRestore();
      expect(Math.max(...visits)).toBeLessThanOrEqual(2);
      expect(Math.max(...reads)).toBeLessThanOrEqual(2);
      expect(Math.max(...counts)).toBeLessThanOrEqual(6);
      calls = 0;
      await view.flush();
      expect(calls).toBe(0);
    } finally {
      install.mockRestore();
      await view.unmount();
    }
  });
