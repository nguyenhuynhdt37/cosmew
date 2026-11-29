/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {createElement} from 'react';
import {Box as InkBox} from '../../../ink/render';
import {renderInk, settle} from '../../../ink/testing';
import {Composer as InkComposer} from '../../../ink/features/composer';
import {dialogFixture, selection} from '../../../ink/features/picker/test-fixture';
import {renderSolid} from '../../testing/render-solid';
import {Composer} from './index';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

function makeFixture(mode: 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions' = 'default') {
  const fixture = dialogFixture({
    permissionMode: mode,
    startSession: () => ({id: 'eq', selection, messages: []}),
    listWorkspaceFiles: () => ['src/main.ts', 'src/test.ts', 'README.md'],
    queuedInput: () => [{steerId: 'q1', content: 'queued follow-up'}],
  });
  fixture.client.createSession();
  fixture.client.setReasoningEffort('low');
  if (mode !== 'bypassPermissions') fixture.client.setPermissionMode(mode);
  return fixture;
}

for (const width of [40, 80, 120]) {
  describe(`Composer Ink/Solid frame equivalence at ${width} columns`, () => {
    const cases: {
      name: string;
      mode?: 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions';
      vim?: boolean;
      props: {
        initialValue?: string;
        busy?: boolean;
        workspaceAccess?: boolean;
        backgroundShells?: number;
        placeholder?: string;
      };
    }[] = [
      {name: 'idle with startup suggestion and effort', props: {}},
      {name: 'bash mode prompt and footer', props: {initialValue: '!git status'}},
      {name: 'multiline prompt with editor hint', props: {initialValue: 'line one\nline two'}},
      {name: 'slash autocomplete menu', props: {initialValue: '/he'}},
      {name: 'file @ autocomplete menu', props: {initialValue: '@src', workspaceAccess: true}},
      {name: 'busy with queued input and shells', props: {busy: true, backgroundShells: 2}},
      {name: 'acceptEdits permission mode', mode: 'acceptEdits', props: {initialValue: 'edit file'}},
      {name: 'plan permission mode', mode: 'plan', props: {initialValue: 'inspect code'}},
      {name: 'bypassPermissions mode', mode: 'bypassPermissions', props: {placeholder: 'Custom placeholder'}},
      {name: 'vim INSERT mode', vim: true, props: {initialValue: 'vim draft'}},
    ];

    for (const entry of cases) {
      test(entry.name, async () => {
        const inkFixture = makeFixture(entry.mode);
        const solidFixture = makeFixture(entry.mode);
        if (entry.vim) {
          inkFixture.client.setEditorMode('vim');
          solidFixture.client.setEditorMode('vim');
        }
        const sharedProps = {...entry.props, width, onSubmit: () => {}};
        const ink = renderInk(createElement(InkBox, {width}, createElement(InkComposer, sharedProps)), {
          fixture: inkFixture,
        });
        Object.defineProperty(ink.stdout, 'columns', {value: width, configurable: true});
        ink.rerender(createElement(InkBox, {width}, createElement(InkComposer, sharedProps)));
        const solid = await renderSolid(() => <Composer {...sharedProps} />, {
          client: solidFixture.client,
          width,
          rows: 40,
        });
        try {
          await settle();
          expect(normalize(solid.frame())).toBe(normalize(ink.lastFrame() ?? ''));
        } finally {
          ink.unmount();
          await solid.unmount();
        }
      });
    }
  });
}
