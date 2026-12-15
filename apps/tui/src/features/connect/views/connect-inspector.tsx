/** @jsxImportSource @opentui/solid */
import type {Account, Integration} from '@cosmew/contracts';
import {For, Match, Show, Switch} from 'solid-js';
import {useClient} from '../../../contexts/client';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {InspectorActions, type InspectorActionItem} from '../../../ui/layout/master-detail';
import {StudioMetaGrid, StudioProblemCard, StudioSection, type StudioMetaRow} from '../../../ui/layout/studio-chrome';
import {TextLine, safeText, wrapText} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import type {PickerItem} from '../../../ui/input/list-picker';
import type {ConnectProviderState} from '../types';
import {accountStatusMeta, isBrokenAccountStatus, providerCatalogLabel, providerEnvVarsLabel} from '../constants';

const CUSTOM_META_ROWS: StudioMetaRow[] = [
  {label: 'Protocols', value: 'OpenAI chat / responses · Anthropic'},
  {label: 'Auth', value: 'API key (OS keyring) · Env var · None'},
  {label: 'Config', value: '~/.cosmew/config.toml'},
];

export function ConnectRootInspector(props: {
  step: ConnectProviderState['step'];
  detailWidth: number;
  item: PickerItem | undefined;
  accounts: readonly Account[];
  integrationFor: (id?: string) => Integration | undefined;
  actions: readonly InspectorActionItem[];
  detailFocused: boolean;
  actionCursor: number;
  busy: boolean;
  onInvokeAction: (idx: number) => void;
  onActivate: (id: string) => void;
}) {
  const client = useClient();
  const theme = useTheme();
  const ui = useUiTheme();

  return (
    <Switch
      fallback={
        <Box flexDirection="column" width={props.detailWidth} minWidth={0}>
          <TextLine color={theme.color('foregroundMuted')}>
            {props.step === 'accounts'
              ? 'No connected accounts yet. Switch to providers to sign in.'
              : 'Select an AI provider to view authentication methods and connect.'}
          </TextLine>
          <InspectorActions
            actions={props.actions}
            focused={props.detailFocused}
            cursor={props.actionCursor}
            onInvoke={props.onInvokeAction}
          />
        </Box>
      }
    >
      <Match when={props.item && props.step === 'provider' && props.item.id === '__custom'}>
        <Box flexDirection="column" width={props.detailWidth} minWidth={0}>
          <Text bold color={ui.color('rule')} wrap="truncate-end">
            Custom OpenAI / Anthropic provider
          </Text>
          <StudioSection title="Provider details" width={props.detailWidth} divider marginTop={1}>
            <StudioMetaGrid width={props.detailWidth} rows={CUSTOM_META_ROWS} />
          </StudioSection>
          <Box marginTop={1} flexDirection="column" minWidth={0}>
            <For
              each={wrapText(
                'Connect self-hosted gateways, LiteLLM, vLLM, 9router, or corporate endpoints. API keys stay inside your OS keyring or environment variable reference.',
                Math.max(16, props.detailWidth - 2),
              )}
            >
              {line => <TextLine>{line}</TextLine>}
            </For>
          </Box>
          <InspectorActions
            actions={props.actions}
            focused={props.detailFocused}
            cursor={props.actionCursor}
            onInvoke={props.onInvokeAction}
          />
        </Box>
      </Match>

      <Match when={props.item && props.step === 'provider' ? props.item : undefined}>
        {item => {
          const integration = () => props.integrationFor(item().id);
          const providerMetaRows = (): StudioMetaRow[] => {
            const current = integration();
            const linked = current
              ? props.accounts.filter(a => a.providerId === current.provider.id && a.status !== 'logged-out')
              : [];
            return [
              {
                label: 'Status',
                value: linked.length ? `✔ ${linked.length} connected account(s)` : 'Not connected yet',
                tone: linked.length ? 'success' : 'foregroundMuted',
              },
              {label: 'Endpoint', value: current?.provider.baseURL ?? ''},
              {label: 'Catalog', value: providerCatalogLabel(current)},
              {label: 'Env vars', value: providerEnvVarsLabel(current)},
            ];
          };
          return (
            <Box flexDirection="column" width={props.detailWidth} minWidth={0}>
              <Text bold color={ui.color('rule')} wrap="truncate-end">
                {safeText(integration()?.provider.name ?? item().label)}
              </Text>
              <StudioSection title="Provider details" width={props.detailWidth} divider marginTop={1}>
                <StudioMetaGrid width={props.detailWidth} rows={providerMetaRows()} />
              </StudioSection>
              <StudioSection title="Sign-in methods" width={props.detailWidth} marginTop={1}>
                <Show
                  when={integration()?.methods.length}
                  fallback={<TextLine color={theme.color('foregroundMuted')}>• API key</TextLine>}
                >
                  <For each={integration()!.methods}>
                    {method => (
                      <Text minWidth={0} wrap="truncate-end">
                        <Text color={theme.color('foreground')}>{`• ${safeText(method.name)}`}</Text>
                        <Show when={method.description}>
                          {desc => <Text color={theme.color('foregroundMuted')}>{` — ${safeText(desc())}`}</Text>}
                        </Show>
                      </Text>
                    )}
                  </For>
                </Show>
              </StudioSection>
              <Box marginTop={1} flexDirection="column" minWidth={0}>
                <TextLine color={theme.color('foregroundMuted')}>
                  Credentials are stored securely in your OS keyring (never plaintext).
                </TextLine>
              </Box>
              <InspectorActions
                actions={props.actions}
                focused={props.detailFocused}
                cursor={props.actionCursor}
                onInvoke={props.onInvokeAction}
              />
            </Box>
          );
        }}
      </Match>

      <Match when={props.item}>
        {item => {
          const acc = () => props.accounts.find(a => a.id === item().id);
          const accountMetaRows = (): StudioMetaRow[] => {
            const current = acc();
            const provider = current ? props.integrationFor(current.providerId)?.provider : undefined;
            const modelsCount = current ? client.cachedModels(current.id).length : 0;
            const isActiveAcc = current ? client.status().activeAccount?.id === current.id : false;
            const statusMeta = current
              ? accountStatusMeta(current.status, isActiveAcc)
              : {label: 'Unknown', tone: 'foregroundMuted' as const};
            return [
              {label: 'Status', value: statusMeta.label, tone: statusMeta.tone},
              {label: 'Provider', value: provider?.name ?? current?.providerId ?? ''},
              ...(current
                ? [
                    {
                      label: 'Auth',
                      value:
                        current.credential.kind === 'env'
                          ? `env ($${current.credential.name})`
                          : current.credential.kind,
                    },
                    {label: 'Cached models', value: String(modelsCount)},
                  ]
                : []),
              ...(provider?.baseURL ? [{label: 'Endpoint', value: provider.baseURL}] : []),
            ];
          };
          const brokenAccount = () => {
            const current = acc();
            return current && isBrokenAccountStatus(current.status) ? current : undefined;
          };
          return (
            <Box flexDirection="column" width={props.detailWidth} minWidth={0}>
              <Text bold color={ui.color('rule')} wrap="truncate-end">
                {safeText(acc()?.alias ?? item().label)}
              </Text>
              <StudioSection title="Account details" width={props.detailWidth} divider marginTop={1}>
                <StudioMetaGrid width={props.detailWidth} rows={accountMetaRows()} />
              </StudioSection>
              <Show when={brokenAccount()}>
                {brokenAcc => (
                  <Box marginTop={1} flexDirection="column" minWidth={0}>
                    <StudioProblemCard
                      title="Account needs re-authentication"
                      explanation={
                        (brokenAcc().status as string) === 'expired'
                          ? 'Your saved credential has expired. Re-authenticate to refresh access and continue using this account.'
                          : 'Your saved credential was rejected or is no longer valid. Re-authenticate to restore access.'
                      }
                      quickFixLabel="Re-authenticate"
                      onQuickFix={() => {
                        if (!props.busy) props.onActivate(brokenAcc().id);
                      }}
                      tone="warning"
                      isActive={!props.busy}
                      width={Math.max(16, props.detailWidth - 2)}
                    />
                  </Box>
                )}
              </Show>
              <InspectorActions
                actions={props.actions}
                focused={props.detailFocused}
                cursor={props.actionCursor}
                onInvoke={props.onInvokeAction}
              />
            </Box>
          );
        }}
      </Match>
    </Switch>
  );
}
