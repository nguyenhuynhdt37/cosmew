/** @jsxImportSource @opentui/solid */
import {expect, spyOn, test} from 'bun:test';
import {createElement, type ComponentType} from 'react';
import type {JSX} from '@opentui/solid';
import {renderInk, settle} from '../../../ink/testing';
import * as terminal from '../../../ink/hooks/use-terminal-size';
import {ThemeEngine} from '../../../theme/theme';
import {dialogFixture} from '../../../ink/features/picker/test-fixture';
import {render} from './testing';
import {ModelsDialog, EffortDialog} from '.';
import {ConnectDialog} from '../connect';
import {SettingsDialog} from '../settings';
import {ModelsDialog as InkModels, EffortDialog as InkEffort} from '../../../ink/features/models';
import {ConnectDialog as InkConnect} from '../../../ink/features/connect';
import {SettingsDialog as InkSettings} from '../../../ink/features/settings';
const normalize = (value: string) =>
  value
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();
for (const width of [40, 80, 120]) {
  const cases: {
    name: string;
    ink: Parameters<typeof createElement>[0];
    props?: Record<string, unknown>;
    solid: () => JSX.Element;
    keys?: string[];
  }[] = [
    {name: 'models', ink: InkModels, solid: () => <ModelsDialog width={width} visibleRows={8} />},
    {
      name: 'model effort choices',
      ink: InkModels,
      solid: () => <ModelsDialog width={width} visibleRows={8} />,
      keys: ['\r'],
    },
    {name: 'effort slider', ink: InkEffort, solid: () => <EffortDialog width={width} visibleRows={8} />},
    {name: 'connect providers', ink: InkConnect, solid: () => <ConnectDialog width={width} visibleRows={8} />},
    {
      name: 'connect key',
      ink: InkConnect,
      solid: () => <ConnectDialog width={width} visibleRows={8} />,
      keys: ['\r', '\r'],
    },
    {
      name: 'accounts',
      ink: InkConnect,
      props: {initialStep: 'accounts'},
      solid: () => <ConnectDialog width={width} visibleRows={8} initialStep="accounts" />,
    },
    ...(['Config', 'Status', 'Usage', 'Stats'] as const).map(initialTab => ({
      name: `settings ${initialTab}`,
      ink: InkSettings,
      props: {initialTab},
      solid: () => <SettingsDialog width={width} visibleRows={8} initialTab={initialTab} />,
    })),
  ];
  for (const item of cases)
    test(`${item.name} matches Ink at ${width} columns`, async () => {
      const size = spyOn(terminal, 'useTerminalSize').mockReturnValue({columns: width, rows: 40});
      const fixture = dialogFixture();
      const inkTheme = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
      const solidTheme = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
      const ink = renderInk(
        createElement(item.ink as ComponentType<Record<string, unknown>>, {width, visibleRows: 8, ...item.props}),
        {fixture, themeEngine: inkTheme},
      );
      Object.defineProperty(ink.stdout, 'columns', {value: width});
      ink.rerender(
        createElement(item.ink as ComponentType<Record<string, unknown>>, {width, visibleRows: 8, ...item.props}),
      );
      const solid = await render(item.solid, fixture, {width, rows: 40, themeEngine: solidTheme});
      try {
        await settle();
        for (const input of item.keys ?? []) {
          ink.stdin.write(input);
          await settle();
          await solid.press(input);
        }
        expect(normalize(solid.frame())).toBe(normalize(ink.lastFrame() ?? ''));
      } finally {
        size.mockRestore();
        ink.unmount();
        await solid.unmount();
      }
    });
}
