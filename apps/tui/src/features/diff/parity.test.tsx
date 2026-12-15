/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';

import type {WorkspaceDiffReport, ToolResult} from '@cosmew/sdk';

import {renderSolid} from '../../testing/render-solid';
import {Diff} from './views/diff-view';
import {ToolDiff} from './views/tool-diff';
import {DiffSidePanel} from './panel/main';
export const report: WorkspaceDiffReport = {
  workspace: '/w',
  gitAvailable: true,
  base: 'uncommitted',
  totalAdditions: 2,
  totalDeletions: 1,
  files: [
    {
      path: 'src/example.ts',
      status: 'modified',
      layer: 'unstaged',
      additions: 1,
      deletions: 1,
      lines: [
        {type: 'hunk', oldLine: null, newLine: null, content: '@@ -7,1 +7,1 @@'},
        {type: 'del', oldLine: 7, newLine: null, content: 'const old = "old";'},
        {type: 'add', oldLine: null, newLine: 7, content: 'const next = "new";'},
      ],
    },
    {
      path: 'tests/generated/other.ts',
      status: 'added',
      layer: 'staged',
      additions: 1,
      deletions: 0,
      lines: [{type: 'add', oldLine: null, newLine: 1, content: 'other'}],
    },
  ],
};
export const result: ToolResult = {
  callId: 'x',
  name: 'edit',
  status: 'ok',
  content: JSON.stringify({
    changes: [{path: 'src/example.ts', action: 'update', diff: '@@ -7,1 +7,1 @@\n-old\n+new'}],
    diagnostics: ['a.ts:7 TS2322: incompatible type'],
  }),
};
const normalize = (s: string) =>
  s
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();
for (const width of [40, 80, 120])
  for (const kind of ['dialog', 'tool', 'panel'] as const)
    test(`${kind} frame matches Ink at ${width} columns`, async () => {
      const solid = await renderSolid(
        () =>
          kind === 'dialog' ? (
            <Diff report={report} width={width} maxLines={5} />
          ) : kind === 'tool' ? (
            <ToolDiff result={result} width={width} />
          ) : (
            <DiffSidePanel report={report} width={width} height={24} />
          ),
        {width, rows: 50},
      );
      try {
        expect(normalize(solid.frame())).toMatchSnapshot();
      } finally {
        await solid.unmount();
      }
    });
