/** @jsxImportSource @opentui/solid */
import {describe, expect, test} from 'bun:test';
import {createElement} from 'react';
import type {SessionSummary} from '@cosmew/contracts';
import {renderInk, settle} from '../../../ink/testing';
import {dialogFixture, selection} from '../../../ink/features/picker/test-fixture';
import {SessionsDialog as InkSessionsDialog} from '../../../ink/features/sessions';
import {renderSolid} from '../../testing/render-solid';
import {SessionsDialog} from '.';

const normalize = (frame: string) =>
  frame
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();

const session: SessionSummary = {
  id: 'sess-1',
  title: 'Rendering fixes',
  preview: 'Inspect rendering and layout',
  selection,
  messageCount: 2,
  revision: 1,
  lastState: 'committed',
};

test('sessions resume from filtered catalog', async () => {
  const fixture = dialogFixture({
    listSessions: () => [session],
    getSession: () => ({...session, messages: []}),
    resumeSession: id => ({id, selection, messages: []}),
  });
  const view = await renderSolid(() => <SessionsDialog />, {client: fixture.client, width: 100, rows: 40});
  try {
    await view.press('rendering');
    await view.press('\r');
    await view.press('\r');
    expect(fixture.client.status().activeSessionId).toBe(session.id);
  } finally {
    await view.unmount();
  }
});

test('sessions Ctrl+N starts a new session instead of moving the picker highlight', async () => {
  let created = 0;
  const fixture = dialogFixture({
    listSessions: () => [session],
    startSession: () => {
      created++;
      return {id: `new-${created}`, selection, messages: []};
    },
  });
  const view = await renderSolid(() => <SessionsDialog />, {client: fixture.client, width: 100, rows: 40});
  try {
    await view.press('\x0e');
    expect(created).toBe(1);
    expect(fixture.client.status().activeSessionId).toBe('new-1');
  } finally {
    await view.unmount();
  }
});

test('session deletion failure keeps item and reports honest error', async () => {
  const fixture = dialogFixture({listSessions: () => [session], deleteSession: () => false});
  const view = await renderSolid(() => <SessionsDialog />, {client: fixture.client, width: 100, rows: 40});
  try {
    await view.press('\r');
    await view.press('\x1b[B');
    await view.press('\r');
    await view.press('\x1b[B');
    await view.press('\r');
    expect(view.frame()).toContain('not deleted');
  } finally {
    await view.unmount();
  }
});

describe('SessionsDialog Ink/Solid frame equivalence', () => {
  for (const width of [40, 80, 120]) {
    test(`matches Ink frame at ${width} columns`, async () => {
      const fixture = dialogFixture({listSessions: () => [session]});
      const ink = renderInk(createElement(InkSessionsDialog, {width, visibleRows: 8}), {fixture});
      Object.defineProperty(ink.stdout, 'columns', {value: width, configurable: true});
      ink.stdout.emit('resize');
      await settle();
      const solid = await renderSolid(() => <SessionsDialog width={width} visibleRows={8} />, {
        client: fixture.client,
        width,
        rows: 40,
      });
      try {
        expect(normalize(solid.frame())).toBe(normalize(ink.lastFrame() ?? ''));
      } finally {
        ink.unmount();
        await solid.unmount();
      }
    });
  }
});
