/** @jsxImportSource @opentui/solid */
import type {Integration} from '@cosmew/contracts';
import {For, Show, type JSX} from 'solid-js';
import {useClient} from '../../../contexts/client';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useTheme} from '../../../contexts/theme';
import {useUiText} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {KeyHint} from '../../../ui/input/key-hint';
import {StudioMetaGrid, StudioSection, type StudioMetaRow} from '../../../ui/layout/studio-chrome';
import {TextLine, safeText, wrapText} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import type {PickerItem} from '../../../ui/input/list-picker';
import type {DialogProps} from '../../../ui/dialog/picker-dialog';
import type {ConnectProviderState} from '../types';
import {accountStatusMeta, providerCatalogLabel, providerEnvVarsLabel} from '../constants';
import {CustomProviderSummaryCard} from '../wizard/custom-summary-card';

export function useOnboardingPickerProps(params: {
  onboardingStep: () => string | undefined;
  dialogProps: () => DialogProps & {onCancel?: () => void};
  step: () => ConnectProviderState['step'];
}) {
  const terminal = useTerminalSize();
  const copy = useUiText(
    {
      onboardingBack: 'to select · Esc back',
      onboardingClose: 'to select · Esc to close',
    },
    {
      onboardingBack: 'chọn · Esc quay lại',
      onboardingClose: 'chọn · Esc đóng',
    },
  );
  const hasBack = () =>
    Boolean(params.dialogProps().onCancel) || Boolean(params.onboardingStep()) || params.step() !== 'provider';
  return {
    get step() {
      return params.onboardingStep();
    },
    get visibleRows() {
      return params.dialogProps().visibleRows ?? (params.onboardingStep() && terminal().rows < 24 ? 5 : undefined);
    },
    get footer() {
      return params.onboardingStep() ? (
        <KeyHint keys="Enter" label={hasBack() ? copy().onboardingBack : copy().onboardingClose} essential />
      ) : undefined;
    },
  };
}

export function ConnectStepInfo(props: {
  state: ConnectProviderState;
  integration: Integration | undefined;
}): JSX.Element {
  const theme = useTheme();
  const copy = useUiText(
    {
      keyDestination: (url: string) => `Your key is sent only to ${url}`,
      env: 'or use',
      or: ' or ',
      code: 'Code',
      remove: (id: string | undefined) =>
        `Deletes [model_providers.${id}] from ~/.cosmew/config.toml and removes its local credentials.`,
      credentials: 'Local credentials will be deleted; you will need to sign in again.',
    },
    {
      keyDestination: (url: string) => `Khóa chỉ được gửi đến ${url}`,
      env: 'hoặc dùng',
      or: ' hoặc ',
      code: 'Mã',
      remove: (id: string | undefined) =>
        `Xóa [model_providers.${id}] khỏi ~/.cosmew/config.toml và xóa thông tin xác thực trên máy.`,
      credentials: 'Thông tin xác thực trên máy sẽ bị xóa. Bạn sẽ cần đăng nhập lại.',
    },
  );
  const st = () => props.state;
  const catalog = () => props.integration?.modelsDev;
  const challenge = () => st().authChallenge;

  return (
    <>
      {catalog() && props.integration ? (
        <>
          <TextLine>{copy().keyDestination(props.integration.provider.baseURL)}</TextLine>
          {catalog()!.env.length ? (
            <TextLine>{`${copy().env} ${catalog()!
              .env.map(name => `$${name}`)
              .join(copy().or)}`}</TextLine>
          ) : null}
        </>
      ) : null}
      {st().verificationSummary && st().step === 'done' ? (
        <TextLine color={theme.color('success')}>{st().verificationSummary!}</TextLine>
      ) : null}
      {challenge() ? (
        <>
          <TextLine>{challenge()!.authorizationURL}</TextLine>
          {challenge()!.userCode ? <TextLine>{`${copy().code}: ${challenge()!.userCode}`}</TextLine> : null}
        </>
      ) : null}
      {st().step === 'confirm-remove-provider' ? <TextLine>{copy().remove(st().providerId)}</TextLine> : null}
      {st().step === 'confirm' ? <TextLine>{copy().credentials}</TextLine> : null}
    </>
  );
}

function stepGuidanceNote(
  st: ConnectProviderState,
  highlighted: PickerItem | undefined,
  accountAlias: string | undefined,
): string {
  switch (st.step) {
    case 'method':
      return highlighted?.description
        ? highlighted.description
        : 'Choose an authentication method. API keys are stored inside your OS keyring.';
    case 'secret':
      return 'API keys are masked to the last 4 characters and stored securely in your OS keyring (never plaintext).';
    case 'env':
      return 'Enter the environment variable NAME (e.g. OPENAI_API_KEY). Cosmew never writes secret values to disk.';
    case 'oauth':
      return 'Complete sign-in in your browser, then paste the authorization code if prompted. Use Ctrl+Y or the copy button to copy the URL.';
    case 'done':
      return 'Choose a model for this account, connect another provider, or return to your conversation.';
    case 'actions':
      return highlighted?.description ?? 'Manage this connected account, switch models, rename, or sign out.';
    case 'rename':
      return `Current alias: ${safeText(accountAlias ?? st.providerLabel ?? '')}. Renaming updates only the display label.`;
    case 'confirm':
      return st.pendingAction === 'remove'
        ? 'Removes this account entry and deletes its local credential. Revoke remote API keys in the provider console.'
        : 'Signs out by deleting the local credential. Revoke remote API keys in the provider console if needed.';
    case 'confirm-remove-provider':
      return `Removes [model_providers.${safeText(st.providerId ?? '')}] from ~/.cosmew/config.toml and clears local credentials.`;
    default:
      return 'Credentials are stored securely in your OS keyring.';
  }
}

export function ConnectSubStepDetail(props: {
  state: ConnectProviderState;
  width: number;
  integrationFor: (id?: string) => Integration | undefined;
  hasCustomApiKey?: boolean;
  highlightedOption?: PickerItem;
}) {
  const client = useClient();
  const theme = useTheme();
  const ui = useUiTheme();
  const muted = () => theme.color('foregroundMuted');

  return (
    <Show
      when={!props.state.step.startsWith('custom-')}
      fallback={
        <CustomProviderSummaryCard
          state={props.state}
          width={props.width}
          hasCustomApiKey={props.hasCustomApiKey}
          highlightedOption={props.highlightedOption}
        />
      }
    >
      {(() => {
        const st = () => props.state;
        const integration = () => props.integrationFor(st().providerId);
        const targetAcc = () => {
          const targetAccId = st().accountId ?? st().connectedAccountId;
          return targetAccId ? client.listAccounts().find(a => a.id === targetAccId) : undefined;
        };
        const summaryRows = (): StudioMetaRow[] => {
          const current = st();
          const currentIntegration = integration();
          const acc = targetAcc();
          const isActiveAcc = acc ? client.status().activeAccount?.id === acc.id : false;
          const linked = currentIntegration
            ? client
                .listAccounts()
                .filter(a => a.providerId === currentIntegration.provider.id && a.status !== 'logged-out')
            : [];
          const rows: StudioMetaRow[] = [];
          if (current.step === 'done' && current.verificationSummary) {
            rows.push({label: 'Status', value: current.verificationSummary, tone: 'success'});
          } else if (acc) {
            const statusMeta = accountStatusMeta(acc.status, isActiveAcc);
            rows.push({label: 'Status', value: statusMeta.label, tone: statusMeta.tone});
            rows.push({
              label: 'Auth',
              value: acc.credential.kind === 'env' ? `env ($${acc.credential.name})` : acc.credential.kind,
            });
          } else {
            rows.push({
              label: 'Status',
              value: linked.length ? `✔ ${linked.length} connected account(s)` : 'Not connected yet',
              tone: linked.length ? 'success' : 'foregroundMuted',
            });
          }
          if (currentIntegration?.provider.baseURL) {
            rows.push({label: 'Endpoint', value: currentIntegration.provider.baseURL});
          }
          if (acc) {
            rows.push({label: 'Cached models', value: String(client.cachedModels(acc.id).length)});
          }
          const catalogText = providerCatalogLabel(currentIntegration);
          if (catalogText) rows.push({label: 'Catalog', value: catalogText});
          const envVarsText = providerEnvVarsLabel(currentIntegration);
          if (envVarsText) rows.push({label: 'Env vars', value: envVarsText});
          if (current.authChallenge?.userCode) {
            rows.push({label: 'Code', value: current.authChallenge.userCode, tone: 'accent'});
          }
          return rows;
        };
        const wrapWidth = () => Math.max(16, props.width - 2);
        return (
          <Box flexDirection="column" width={props.width} minWidth={0}>
            <Text bold color={ui.color('rule')} wrap="truncate-end">
              {safeText(st().providerLabel ?? integration()?.provider.name ?? st().providerId ?? 'Connection summary')}
            </Text>
            <StudioSection title="Connection details" width={props.width} divider marginTop={1}>
              <StudioMetaGrid width={props.width} rows={summaryRows()} />
            </StudioSection>
            <Show when={integration()?.methods.length}>
              <StudioSection title="Sign-in methods" width={props.width} marginTop={1}>
                <For each={integration()!.methods}>
                  {method => (
                    <Text minWidth={0} wrap="truncate-end">
                      <Text color={theme.color('foreground')}>{`• ${safeText(method.name)}`}</Text>
                      <Show when={method.description}>
                        {desc => <Text color={muted()}>{` — ${safeText(desc())}`}</Text>}
                      </Show>
                    </Text>
                  )}
                </For>
              </StudioSection>
            </Show>
            <StudioSection title="Guidance" width={props.width} marginTop={1}>
              <For each={wrapText(stepGuidanceNote(st(), props.highlightedOption, targetAcc()?.alias), wrapWidth())}>
                {line => <TextLine>{line}</TextLine>}
              </For>
            </StudioSection>
            <Box marginTop={1} flexDirection="column" minWidth={0}>
              <TextLine color={muted()}>OS Keyring security: secrets are never stored in plaintext config.</TextLine>
            </Box>
          </Box>
        );
      })()}
    </Show>
  );
}
