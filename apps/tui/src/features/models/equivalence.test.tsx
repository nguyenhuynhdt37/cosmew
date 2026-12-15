/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';

import type {JSX} from '@opentui/solid';
import {settle} from '../../testing/wait';

import {ThemeEngine} from '../../theme/engine';
import {dialogFixture} from '../../testing/dialog-fixture';
import {render} from '../../testing/feature-harnesses/models-testing';
import {ModelsDialog} from './main';
import {EffortDialog} from './views/effort-dialog';
import {ConnectDialog} from '../connect/main';
import {SettingsDialog} from '../settings/main';

const normalize = (value: string) =>
  value
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .trimEnd();
for (const width of [40, 80, 120]) {
  const cases: {
    name: string;

    solid: () => JSX.Element;
    keys?: string[];
  }[] = [
    {name: 'models', solid: () => <ModelsDialog width={width} visibleRows={8} />},
    {
      name: 'model effort choices',
      solid: () => <ModelsDialog width={width} visibleRows={8} />,
      keys: ['\x05'],
    },
    {name: 'effort slider', solid: () => <EffortDialog width={width} visibleRows={8} />},
    {name: 'connect providers', solid: () => <ConnectDialog width={width} visibleRows={8} />},
    {
      name: 'connect key',
      solid: () => <ConnectDialog width={width} visibleRows={8} />,
      keys: ['\r', '\r'],
    },
    {
      name: 'accounts',
      solid: () => <ConnectDialog width={width} visibleRows={8} initialStep="accounts" />,
    },
    ...(['Config', 'Status', 'Usage', 'Stats'] as const).map(initialTab => ({
      name: `settings ${initialTab}`,
      solid: () => <SettingsDialog width={width} visibleRows={8} initialTab={initialTab} />,
    })),
  ];
  for (const item of cases)
    test(`${item.name} matches Ink at ${width} columns`, async () => {
      const fixture = dialogFixture();

      const solidTheme = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});

      const solid = await render(item.solid, fixture, {width, rows: 40, themeEngine: solidTheme});
      try {
        await settle();
        for (const input of item.keys ?? []) {
          await settle();
          await solid.press(input);
        }
        expect(normalize(solid.frame())).toMatchSnapshot();
      } finally {
        await solid.unmount();
      }
    });
}
