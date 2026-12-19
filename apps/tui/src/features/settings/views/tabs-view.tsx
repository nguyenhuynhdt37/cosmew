/** @jsxImportSource @opentui/solid */
import {createMemo, Show} from 'solid-js';
import {quotaAccounts} from '../logic';
import {reportRows} from '../../usage/logic';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {ClickableFooterBar} from '../../../ui/layout/action-bar';
import {DialogBody} from '../../../ui/dialog/dialog-layout';
import {safeText, TextLine} from '../../../ui/primitives/text-line';
import {SettingsFields, UsageOverview} from './overview-view';
import type {SettingsState} from '../hooks/use-settings';

export function SettingsTabsView(props: {state: SettingsState}) {
  return (
    <Show when={props.state.page()} keyed>
      {view => {
        const usage = createMemo(() => {
          props.state.revision();
          return view === 'Usage'
            ? {
                accounts: quotaAccounts(props.state.client),
                summary: props.state.client.usage(),
                interventions: props.state.client.sessionInterventions?.(),
              }
            : undefined;
        });
        const report = createMemo(() => {
          props.state.revision();
          return view.endsWith('-details')
            ? reportRows(
                props.state.safeReportClient as Parameters<typeof reportRows>[0],
                view === 'Status-details' ? 'status' : 'usage',
                '',
                true,
              )
            : undefined;
        });
        return (
          <DialogBody arrowKeys>
            {report() ? (
              report()!.map(row => <TextLine>{row}</TextLine>)
            ) : usage() ? (
              <UsageOverview
                accounts={usage()!.accounts}
                summary={usage()!.summary}
                interventions={usage()!.interventions}
                width={props.state.size.width - 2}
                fullScreen={props.state.fullScreen()}
              />
            ) : (
              <SettingsFields
                groups={props.state.fields()}
                width={props.state.size.width - 2}
                twoColumns={
                  props.state.fullScreen() && props.state.size.width >= 96 && props.state.fields().length >= 2
                }
              />
            )}
          </DialogBody>
        );
      }}
    </Show>
  );
}

export function SettingsFooterView(props: {state: SettingsState}) {
  const theme = useTheme();
  const muted = () => theme.color('foregroundMuted');

  return (
    <Show
      when={props.state.tab() === 'Config'}
      fallback={
        <>
          <Show when={props.state.tab() === 'Status' && props.state.untrusted().count > 0}>
            <ClickableFooterBar
              items={[
                {
                  id: 'untrusted',
                  keys: 'Enter',
                  label: props.state.copy('review untrusted settings in /permissions'),
                  disabled: props.state.task.busy(),
                  onTrigger: () => {
                    props.state.onNavigate('permissions');
                  },
                },
              ]}
            />
          </Show>
          <ClickableFooterBar items={props.state.nonConfigNavigationFooter()} />
          <Show when={props.state.tab() === 'Usage' || props.state.tab() === 'Status'}>
            <ClickableFooterBar items={props.state.detailFooterItems()} />
          </Show>
        </>
      }
    >
      <Show when={!props.state.configSplit() && props.state.showDetailLine() && props.state.highlightedRow()}>
        {row => (
          <Box minWidth={0}>
            <Text wrap="truncate-end">
              <Text bold color={theme.color('accent')}>
                {safeText(props.state.rowScope(row()))}
              </Text>
              <Text color={muted()}>{` · ${safeText(props.state.rowDescription(row()))}`}</Text>
            </Text>
          </Box>
        )}
      </Show>
      <Show when={props.state.statusMessage()}>
        {message => (
          <TextLine wrap="truncate-end" color={theme.color(message().tone === 'error' ? 'error' : 'warning')}>
            {message().text}
          </TextLine>
        )}
      </Show>
      <Show
        when={props.state.configSplit() && props.state.focus.detailFocused()}
        fallback={
          <>
            <ClickableFooterBar wrap items={props.state.configEditFooterItems()} />
            <ClickableFooterBar wrap items={props.state.configNavFooterItems()} />
          </>
        }
      >
        <ClickableFooterBar wrap items={props.state.configDetailFooterItems()} />
      </Show>
    </Show>
  );
}
