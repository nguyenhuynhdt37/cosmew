/** @jsxImportSource @opentui/solid */
import {expect, test} from 'bun:test';

import type {JSX} from '@opentui/solid';

import {Box, Text} from '../../ui';
import {createClientFixture} from '../../../solid/testing';

import {ThemeEngine} from '../../../theme/theme';
import {renderSolid} from '../../testing/render-solid';
import {Header} from '../header';
import {Welcome} from '../welcome';
import {ContextMeter} from '../context-meter';
import {Notices} from '../notices';
import {ComposerFooter, SandboxBanner, SessionModeBanner, type ComposerFooterProps} from '.';

for (const width of [24, 40, 80, 120]) {
  const client = createClientFixture().client;
  const status = {...client.status(), workspace: '/Users/test/a-long-workspace/日本語'};
  const context = {...client.context(), estimateTokens: 850, limitTokens: 1000, estimatedPercent: 85};
  const notices = [
    {
      id: 'a',
      text: 'Background command completed with enough words to wrap in a small terminal',
      kind: 'event' as const,
    },
    {id: 'b', text: 'Warning: workspace changed'},
    {id: 'c', text: 'Failed task', kind: 'event' as const, ok: false},
  ];
  const footers: ComposerFooterProps[] = [
    ...(['default', 'acceptEdits', 'plan', 'bypassPermissions'] as const).map(mode => ({mode, width})),
    {mode: 'default', width, message: 'Esc again to clear'},
    {mode: 'default', width, remaining: 10},
    {mode: 'plan', width, bash: true, busy: true, agents: 1},
    {mode: 'plan', width, busy: true, agents: 1, shells: 2, transcriptHint: 'ctrl+o for transcript'},
    {mode: 'default', width, context: {usedTokens: 42000, modelLimitTokens: 500000}},
    {mode: 'default', width, context: {usedTokens: 42000, modelLimitTokens: null}},
    {mode: 'default', width, shortcuts: [['ctrl+c cancel', 'ctrl+d exit'], ['ctrl+g editor'], ['shift+tab cycle']]},
  ];
  const cases: {name: string; solid: () => JSX.Element}[] = [
    {
      name: 'header',
      solid: () => <Header status={status} version="0.1.0" width={width} preview stateLabel="ready" />,
    },
    {
      name: 'welcome',
      solid: () => <Welcome status={status} width={width} />,
    },
    {
      name: 'context compaction',
      solid: () => <ContextMeter context={context} width={width} />,
    },
    {
      name: 'context unknown',
      solid: () => <ContextMeter context={{...context, limitTokens: null, estimatedPercent: null}} width={width} />,
    },
    {
      name: 'context manual compaction',
      solid: () => <ContextMeter context={{...context, autoCompact: false}} width={width} />,
    },
    {
      name: 'notices',
      solid: () => <Notices notices={notices} width={width} />,
    },
    {
      name: 'sandbox count',
      solid: () => <SandboxBanner enabled count={2} />,
    },
    ...(['chat', 'plan', 'review'] as const).map(mode => ({
      name: `session ${mode}`,
      solid: () => <SessionModeBanner mode={mode} width={width} />,
    })),
    ...footers.map((props, index) => ({
      name: `footer ${index}`,
      solid: () => <ComposerFooter {...props} />,
    })),
  ];
  for (const entry of cases)
    test(`${entry.name} matches Ink at ${width} columns`, async () => {
      const themeEngine = new ThemeEngine({env: {NO_COLOR: '1'}, systemDarkPreference: true});
      await themeEngine.updateAnimation({reducedMotion: true});

      const solid = await renderSolid(
        () => (
          <Box width={width} flexDirection="column">
            <Text>frame</Text>
            {entry.solid()}
          </Box>
        ),
        {width, rows: 60, themeEngine},
      );
      try {
        expect(solid.frame()).toMatchSnapshot();
      } finally {
        await solid.unmount();
      }
    });
}
