/** @jsxImportSource @opentui/solid */
import type {Account, Integration, ProviderAuthChallenge} from '@cosmew/contracts';
import type {CosmewClient} from '@cosmew/sdk';
import {createMemo, createSignal, For, Show, type JSX} from 'solid-js';
import {callClient} from '../../hooks/client-call';
import {useClient} from '../../contexts/client';
import {createKeybindings} from '../../contexts/keymap';
import {useOverlay} from '../../contexts/overlay';
import {useTheme} from '../../contexts/theme';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useUiLanguage, useUiText} from '../../contexts/ui-language';
import {
  Box,
  BreadcrumbBar,
  ClickableFooterBar,
  InspectorActions,
  KeyHint,
  ListPicker,
  MasterDetailPane,
  PillBar,
  StudioMetaGrid,
  StudioOverview,
  StudioProblemCard,
  StudioSection,
  StudioTabs,
  Text,
  TextLine,
  canSplitMasterDetail,
  safeText,
  useDialogFullScreen,
  useDialogRows,
  useMasterDetailFocus,
  useUiTheme,
  wrapText,
  type ActionPill,
  type FooterActionItem,
  type InspectorActionItem,
  type PickerItem,
  type StudioMetaRow,
  type StudioOverviewSegment,
  type StudioOverviewTone,
  type StudioTabItem,
} from '../../ui';
import {Dialog, PickerDialog, TextEntry, useDialogSize, type DialogProps} from '../picker';
import {defaultEnvKeyForProvider, describeProviderError} from '../../../core/features/connect/logic';
import type {ConnectProviderState, ConnectStep} from '../../../core/features/connect/types';
import {
  customEntryLabel,
  customInitialValue,
  CustomModelsPickView,
  CustomProviderSummaryCard,
  customStepTitle,
} from './custom-provider-wizard';

export const STEP_HINTS: Partial<Record<ConnectStep, string>> = {
  provider: 'Type to search · ↑/↓ move · Enter select · Ctrl+A accounts · Esc close',
  method: '↑/↓ move · Enter select · Esc back',
  secret: 'Paste key (Cmd+V / Ctrl+V) · Enter save to keyring · Esc back',
  env: 'Enter variable name (e.g. OPENAI_API_KEY) · Enter save · Esc back',
  oauth: 'Complete sign-in in browser · Ctrl+Y copy URL · Enter submit · Esc cancel',
  done: '↑/↓ move · Enter select · Esc close',
  'custom-name': 'Display name (e.g. My Gateway) · Enter next · Esc back',
  'custom-id': 'Slug for [model_providers.<id>] · Enter next · Esc back',
  'custom-url': 'HTTPS URL (http allowed for localhost only) · Enter next · Esc back',
  'custom-protocol': '↑/↓ move · Enter next · Esc back',
  'custom-auth': '↑/↓ move · Enter next · Esc back',
  'custom-api-key': 'Paste key (Cmd+V / Ctrl+V) · Enter next · Esc back',
  'custom-env': 'Environment variable name (never writes token) · Enter next · Esc back',
  'custom-models-mode': '↑/↓ move · Enter select · Esc back',
  'custom-models-pick': 'Type to search · ↑/↓ move · Enter save · Esc back',
  'custom-models-manual': 'Comma-separated model IDs · Enter save · Esc back',
  'confirm-remove-provider': '↑/↓ move · Enter confirm · Esc back',
  accounts: 'Type to search · ↑/↓ move · Enter manage · Ctrl+A providers · Esc back',
  actions: '↑/↓ move · Enter select · Esc back',
  rename: 'Enter new alias · Enter save · Esc back',
  confirm: '↑/↓ move · Enter confirm · Esc back',
};

export const VI_STEP_HINTS: typeof STEP_HINTS = {
  provider: 'Gõ để tìm · ↑/↓ di chuyển · Enter chọn · Ctrl+A tài khoản · Esc đóng',
  method: '↑/↓ di chuyển · Enter chọn · Esc quay lại',
  secret: 'Dán khóa (Cmd+V / Ctrl+V) · Enter lưu vào kho khóa · Esc quay lại',
  env: 'Nhập tên biến (ví dụ OPENAI_API_KEY) · Enter lưu · Esc quay lại',
  oauth: 'Đăng nhập trong trình duyệt · Ctrl+Y sao chép URL · Enter gửi · Esc hủy',
  done: '↑/↓ di chuyển · Enter chọn · Esc đóng',
  'custom-name': 'Tên hiển thị (ví dụ My Gateway) · Enter tiếp tục · Esc quay lại',
  'custom-id': 'Mã định danh cho [model_providers.<id>] · Enter tiếp tục · Esc quay lại',
  'custom-url': 'URL HTTPS (HTTP chỉ dùng cho localhost) · Enter tiếp tục · Esc quay lại',
  'custom-protocol': '↑/↓ di chuyển · Enter tiếp tục · Esc quay lại',
  'custom-auth': '↑/↓ di chuyển · Enter tiếp tục · Esc quay lại',
  'custom-api-key': 'Dán khóa (Cmd+V / Ctrl+V) · Enter tiếp tục · Esc quay lại',
  'custom-env': 'Tên biến môi trường · Enter tiếp tục · Esc quay lại',
  'custom-models-mode': '↑/↓ di chuyển · Enter chọn · Esc quay lại',
  'custom-models-pick': 'Gõ để tìm · ↑/↓ di chuyển · Enter lưu · Esc quay lại',
  'custom-models-manual': 'ID mô hình cách nhau bằng dấu phẩy · Enter lưu · Esc quay lại',
  'confirm-remove-provider': '↑/↓ di chuyển · Enter xác nhận · Esc quay lại',
  accounts: 'Gõ để tìm · ↑/↓ di chuyển · Enter quản lý · Ctrl+A nhà cung cấp · Esc quay lại',
  actions: '↑/↓ di chuyển · Enter chọn · Esc quay lại',
  rename: 'Nhập bí danh mới · Enter lưu · Esc quay lại',
  confirm: '↑/↓ di chuyển · Enter xác nhận · Esc quay lại',
};

export function connectStepTitle(st: ConnectProviderState, onOnboardingDone?: () => void, vi = false): string {
  const custom = customStepTitle(st, vi);
  if (custom) return custom;
  switch (st.step) {
    case 'provider':
      return onOnboardingDone
        ? vi
          ? 'Kết nối tài khoản'
          : 'Connect an account'
        : vi
          ? 'Kết nối nhà cung cấp'
          : 'Connect a provider';
    case 'method':
      return st.providerLabel
        ? `${vi ? 'Kết nối' : 'Connect'} · ${st.providerLabel}`
        : vi
          ? 'Chọn cách xác thực'
          : 'Choose authentication method';
    case 'secret':
      return [st.providerLabel, vi ? 'Khóa API' : 'API key'].filter(Boolean).join(' · ');
    case 'env':
      return [st.providerLabel, vi ? 'Biến môi trường' : 'Environment variable'].filter(Boolean).join(' · ');
    case 'oauth':
      return [st.providerLabel, vi ? 'Đăng nhập OAuth' : 'OAuth sign-in'].filter(Boolean).join(' · ');
    case 'done':
      return [vi ? 'Đã kết nối' : 'Connected', st.providerLabel].filter(Boolean).join(' · ');
    case 'accounts':
      return vi ? 'Tài khoản đã kết nối' : 'Connected accounts';
    case 'actions':
      return st.providerLabel
        ? `${vi ? 'Tài khoản' : 'Account'} · ${st.providerLabel}`
        : vi
          ? 'Quản lý tài khoản'
          : 'Manage account';
    case 'rename':
      return vi ? 'Đổi tên tài khoản' : 'Rename account';
    case 'confirm':
      return st.pendingAction === 'remove' ? (vi ? 'Xóa tài khoản' : 'Remove account') : vi ? 'Đăng xuất' : 'Sign out';
    default:
      return `${vi ? 'Kết nối' : 'Connect'} · ${st.step}`;
  }
}

export function connectEntryLabel(st: ConnectProviderState, vi = false): string {
  const custom = customEntryLabel(st, vi);
  if (custom) return custom;
  switch (st.step) {
    case 'secret':
      return vi ? 'Khóa API (kho khóa hệ điều hành)' : 'API key (OS keyring)';
    case 'env':
      return vi ? 'Biến môi trường' : 'Environment variable';
    case 'oauth':
      return vi ? 'Mã xác thực' : 'Authorization code';
    case 'rename':
      return vi ? 'Bí danh tài khoản' : 'Account alias';
    default:
      return st.step;
  }
}

export interface AuthFlowContext {
  client: CosmewClient;
  challengeRef: {current: ProviderAuthChallenge | null};
  live: {current: boolean};
  getState: () => ConnectProviderState;
  setState: (next: ConnectProviderState) => void;
  getHistory: () => ConnectStep[];
  replaceStepOnly: (step: ConnectStep) => void;
  pushStep: (step: ConnectStep, patch?: Partial<ConnectProviderState>) => void;
  replaceStep: (step: ConnectStep, patch?: Partial<ConnectProviderState>) => void;
  setTaskMessage: (message: string) => void;
  integrationFor: (id?: string) => Integration | undefined;
  aliasFor: (providerId: string) => string;
  onChanged?: () => void;
  onOnboardingDone?: () => void;
  onConnected?: (accountId: string, modelId?: string) => void;
  pendingModelId?: string;
  hasOnOpenModels: boolean;
  openModels: (id?: string) => void;
  closeDialog: () => void;
  goBack: () => void;
}

export async function authenticateAccount(
  ctx: AuthFlowContext,
  s: ConnectProviderState,
  secret: string,
  signal: AbortSignal,
  challenge = s.authChallenge,
): Promise<void> {
  const provider =
    ctx.client.listProviders().find(p => p.id === s.providerId) ??
    ctx.client.listProviderPresets().find(p => p.id === s.providerId) ??
    ctx.integrationFor(s.providerId)?.provider;
  // Reuse existing non-billable checks only (never trigger a billable generation probe during /login).
  const shouldValidate = provider?.catalog !== 'manual';
  const trimmed = secret.trim();
  ctx.pushStep('busy', {
    draft: s.method === 'env' ? trimmed : '',
    statusMessage: shouldValidate ? 'Verifying connection (non-billable)… Esc cancels.' : 'Saving credential…',
    authChallenge: challenge,
  });
  try {
    const account = await ctx.client.connectAccount(
      {
        providerId: s.providerId!,
        alias: s.aliasDraft || ctx.aliasFor(s.providerId!),
        credential:
          s.method === 'none'
            ? {kind: 'none'}
            : s.method === 'env'
              ? {kind: 'env', name: trimmed}
              : {kind: 'keyring', key: crypto.randomUUID()},
        secret: s.method === 'api-key' ? trimmed : undefined,
        reauthenticateAccountId: s.accountId,
        authChallengeId: challenge?.id,
        authorizationCode: s.method === 'openrouter-oauth' ? trimmed : undefined,
        activate: !ctx.onConnected,
        validate: shouldValidate ? 'non-billable' : false,
      },
      signal,
    );
    ctx.challengeRef.current = null;
    if (signal.aborted || !ctx.live.current) return;
    ctx.onChanged?.();
    if (ctx.onOnboardingDone) {
      ctx.onOnboardingDone();
      return;
    }
    if (ctx.onConnected) {
      ctx.onConnected(account.id, ctx.pendingModelId);
      return;
    }
    const modelsCount = ctx.client.cachedModels(account.id).length;
    const summary = shouldValidate
      ? `✓ Checked ${s.providerLabel ?? s.providerId} (${modelsCount} model${modelsCount === 1 ? '' : 's'})`
      : `✓ Saved ${s.providerLabel ?? s.providerId}`;
    ctx.replaceStep('done', {
      history: ['provider'],
      connectedAccountId: account.id,
      verificationSummary: summary,
      statusMessage: undefined,
    });
  } catch (error) {
    if (challenge) await ctx.client.cancelProviderAuth(challenge.id).catch(() => {});
    ctx.challengeRef.current = null;
    if (signal.aborted || !ctx.live.current) return;
    const returnStep: ConnectStep = s.method === 'api-key' ? 'secret' : s.method === 'env' ? 'env' : 'method';
    ctx.replaceStep(returnStep, {
      history: ctx.getState().history.filter(step => step !== returnStep && step !== 'busy'),
      draft: returnStep === 'env' ? trimmed : '',
      authChallenge: undefined,
      statusMessage: describeProviderError(ctx.client, error, s.providerId),
    });
  }
}

export async function activateAuthMethod(
  ctx: AuthFlowContext,
  st: ConnectProviderState,
  id: string,
  signal: AbortSignal,
): Promise<void> {
  const integration = ctx.integrationFor(st.providerId);
  const method = integration?.methods.find(m => m.id === id);
  if (!method) return;
  if (method.available === false) {
    ctx.setTaskMessage(method.diagnostic ?? 'Authentication unavailable.');
    return;
  }
  const providerId = method.providerId ?? st.providerId!;
  const nextState: ConnectProviderState = {
    ...st,
    providerId,
    method: method.id,
    aliasDraft: st.accountId
      ? ctx.client.listAccounts().find(a => a.id === st.accountId)!.alias
      : ctx.aliasFor(providerId),
  };
  ctx.setState(nextState);
  if (method.id === 'oauth-browser' || method.id === 'openrouter-oauth') {
    ctx.pushStep('busy', {statusMessage: 'Opening browser sign-in… Esc cancels.'});
    const challenge = await ctx.client.beginProviderAuth(providerId, method.id, signal);
    if (signal.aborted || !ctx.live.current) {
      await ctx.client.cancelProviderAuth(challenge.id);
      return;
    }
    ctx.challengeRef.current = challenge;
    ctx.replaceStepOnly('oauth');
    ctx.setState({
      ...nextState,
      history: ctx.getHistory(),
      step: 'oauth',
      authChallenge: challenge,
      statusMessage: undefined,
    });
    if (challenge.autoComplete) await authenticateAccount(ctx, nextState, '', signal, challenge);
  } else if (method.id === 'none') {
    await authenticateAccount(ctx, nextState, '', signal);
  } else if (method.id === 'env') {
    const provider =
      ctx.client.listProviders().find(p => p.id === providerId) ??
      ctx.client.listProviderPresets().find(p => p.id === providerId);
    ctx.pushStep('env', {
      providerId,
      method: method.id,
      aliasDraft: nextState.aliasDraft,
      draft: integration?.modelsDev?.env[0] ?? defaultEnvKeyForProvider(providerId, provider),
    });
  } else {
    ctx.pushStep('secret', {
      providerId,
      method: method.id,
      aliasDraft: nextState.aliasDraft,
    });
  }
}

export async function activateAccountManagementStep(
  ctx: AuthFlowContext,
  st: ConnectProviderState,
  id: string,
  signal: AbortSignal,
): Promise<boolean> {
  if (st.step === 'accounts') {
    const account = ctx.client.listAccounts().find(a => a.id === id);
    if (!account) return true;
    ctx.pushStep(st.logoutOnly ? 'confirm' : 'actions', {
      accountId: id,
      providerId: account.providerId,
      providerLabel: account.alias,
      pendingAction: st.logoutOnly ? 'logout' : undefined,
    });
    return true;
  }
  if (st.step === 'actions') {
    if (id === 'use') {
      if (ctx.hasOnOpenModels) {
        ctx.openModels(st.accountId);
      } else {
        if (ctx.client.status().activeAccount?.id !== st.accountId) {
          await callClient(ctx.client, 'useAccount', st.accountId!);
        }
        ctx.onChanged?.();
        ctx.closeDialog();
      }
    } else if (id === 'logout' || id === 'remove') {
      ctx.pushStep('confirm', {pendingAction: id});
    } else if (id === 'rename') {
      const account = ctx.client.listAccounts().find(a => a.id === st.accountId);
      ctx.pushStep('rename', {draft: account?.alias ?? ''});
    } else {
      ctx.pushStep('method', {accountId: id === 'add' ? undefined : st.accountId});
    }
    return true;
  }
  if (st.step === 'confirm') {
    if (id === 'cancel') {
      ctx.goBack();
      return true;
    }
    const wasActive = ctx.client.status().activeAccount?.id === st.accountId;
    await ctx.client.logoutAccount(st.accountId!, st.pendingAction === 'remove');
    if (signal.aborted || !ctx.live.current) return true;
    ctx.onChanged?.();
    const fallback = wasActive
      ? ctx.client
          .listAccounts()
          .find(a => a.id !== st.accountId && a.status !== 'logged-out' && a.status !== 'invalid')
      : undefined;
    if (fallback) {
      ctx.pushStep('busy', {statusMessage: 'Selecting another connected account…'});
      try {
        await ctx.client.switchAccount(fallback.id, true, undefined, signal);
        if (!signal.aborted && ctx.live.current) {
          ctx.onChanged?.();
          ctx.closeDialog();
        }
      } catch (error) {
        if (signal.aborted || !ctx.live.current) return true;
        if (ctx.client.cachedModels(fallback.id).length) ctx.openModels(fallback.id);
        else
          ctx.replaceStep('accounts', {
            accountId: undefined,
            providerId: undefined,
            statusMessage: describeProviderError(ctx.client, error, fallback.providerId),
          });
      }
      return true;
    }
    ctx.replaceStep('accounts', {
      accountId: undefined,
      providerId: undefined,
      statusMessage:
        'Local credential removed. Revoke remote API keys in the provider console; shell environment values remain in your shell.',
    });
    return true;
  }
  return false;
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

type ConnectStudioTab = 'provider' | 'accounts' | 'custom';

function isBrokenAccountStatus(status: string): boolean {
  return status === 'invalid' || status === 'expired';
}

function accountStatusMeta(status: string, isActive: boolean): {label: string; tone: StudioOverviewTone} {
  if (status === 'expired') return {label: 'Expired', tone: 'warning'};
  if (status === 'invalid') return {label: 'Invalid', tone: 'error'};
  if (status === 'logged-out') return {label: 'Logged out', tone: 'foregroundMuted'};
  if (status === 'unvalidated') return {label: isActive ? '✔ Active (unvalidated)' : 'Unvalidated', tone: 'info'};
  return {label: isActive ? '✔ Active (valid)' : 'Valid', tone: 'success'};
}

function providerCatalogLabel(integration?: Integration): string {
  if (!integration) return '';
  if (integration.modelsDev) return `${integration.modelsDev.modelCount} models`;
  if (integration.provider.models?.length) return `${integration.provider.models.length} configured`;
  return integration.provider.catalog;
}

function providerEnvVarsLabel(integration?: Integration): string {
  if (!integration) return '';
  if (integration.modelsDev?.env.length) return integration.modelsDev.env.map(name => `$${name}`).join(', ');
  if (integration.provider.envKey) return `$${integration.provider.envKey}`;
  return '';
}

export function ConnectDialogView(props: {
  state: ConnectProviderState;
  dialogProps: DialogProps & {onCancel?: () => void};
  onboardingStep?: string;
  onOnboardingDone?: () => void;
  integrations: readonly Integration[];
  accounts?: readonly Account[];
  integrationFor: (id?: string) => Integration | undefined;
  choices: readonly PickerItem[];
  message: string | undefined;
  hintFor: (step: ConnectStep) => string | false | undefined;
  readClipboard?: () => Promise<string | undefined>;
  validateInput?: (value: string) => string | undefined;
  busy: boolean;
  connectedCount?: number;
  brokenAccountCount?: number;
  hasCustomApiKey?: boolean;
  onCopyUrl?: (url: string) => void;
  onSwitchView?: (step: 'provider' | 'accounts') => void;
  onCancel: () => void;
  onActivate: (id: string) => void;
  onSubmit: (value: string) => void;
}) {
  const client = useClient();
  const router = useOverlay();
  const theme = useTheme();
  const ui = useUiTheme();
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const size = useDialogSize(props.dialogProps);
  const {language} = useUiLanguage();
  const isVi = () => language() === 'vi';
  const copy = useUiText(
    {
      onboardingBack: 'to select · Esc back',
      onboardingClose: 'to select · Esc to close',
      connecting: 'Connecting',
      cancel: 'cancel',
      copyUrl: 'copy URL · Esc cancel',
      providers: 'Search providers',
      accounts: 'Search accounts',
    },
    {
      onboardingBack: 'chọn · Esc quay lại',
      onboardingClose: 'chọn · Esc đóng',
      connecting: 'Đang kết nối',
      cancel: 'hủy',
      copyUrl: 'sao chép URL · Esc hủy',
      providers: 'Tìm nhà cung cấp',
      accounts: 'Tìm tài khoản',
    },
  );
  const [highlightedId, setHighlightedId] = createSignal<string>();
  const st = props.state;
  const selectionKey = connectStepTitle(st, props.onOnboardingDone);
  const stepTitle = () => connectStepTitle(st, props.onOnboardingDone, isVi());
  const isCustomStep = st.step.startsWith('custom-');
  const isRootListStep = st.step === 'provider' || st.step === 'accounts';
  const showTopTabs = Boolean(!props.onboardingStep && isRootListStep && props.onSwitchView);
  const isSubStep = !props.onboardingStep && !isRootListStep && st.step !== 'busy';
  const allAccounts = () => props.accounts ?? client.listAccounts();
  const connectedCount = createMemo(
    () => props.connectedCount ?? allAccounts().filter(a => a.status !== 'logged-out').length,
  );
  const brokenAccountCount = createMemo(
    () => props.brokenAccountCount ?? allAccounts().filter(a => isBrokenAccountStatus(a.status)).length,
  );
  const onboardingBack = Boolean(props.dialogProps.onCancel) || Boolean(props.onboardingStep) || st.step !== 'provider';
  const onboardingPicker = {
    get step() {
      return props.onboardingStep;
    },
    get visibleRows() {
      return props.dialogProps.visibleRows ?? (props.onboardingStep && terminal().rows < 24 ? 5 : undefined);
    },
    get footer() {
      return props.onboardingStep ? (
        <KeyHint keys="Enter" label={onboardingBack ? copy().onboardingBack : copy().onboardingClose} essential />
      ) : undefined;
    },
  };
  const info = () => {
    const integration = ['method', 'secret', 'env'].includes(st.step) ? props.integrationFor(st.providerId) : undefined;
    return <ConnectStepInfo state={st} integration={integration} />;
  };

  const studioTabs = createMemo<readonly StudioTabItem<ConnectStudioTab>[]>(() => [
    {id: 'provider', label: 'Providers', count: props.integrations.length},
    {
      id: 'accounts',
      label: 'Connected',
      compactLabel: 'Accounts',
      count: connectedCount(),
      attention: brokenAccountCount() > 0,
    },
    {id: 'custom', label: '+ Custom Provider', compactLabel: '+ Custom'},
  ]);

  const overviewSegments = createMemo<readonly StudioOverviewSegment[]>(() => {
    const segments: StudioOverviewSegment[] = [
      {
        label: `${props.integrations.length} ${props.integrations.length === 1 ? 'provider' : 'providers'}`,
        tone: 'info',
      },
    ];
    if (brokenAccountCount() > 0) {
      segments.push({label: `${brokenAccountCount()} need attention`, tone: 'warning'});
    }
    return segments;
  });

  const selectStudioTab = (next: ConnectStudioTab) => {
    if (props.busy) return;
    if (next === 'custom') {
      props.onActivate('__custom');
      return;
    }
    if (next !== st.step) props.onSwitchView?.(next);
  };

  const renderTopTabs = () =>
    showTopTabs ? (
      <StudioTabs
        tabs={studioTabs()}
        selected={st.step === 'accounts' ? 'accounts' : 'provider'}
        onSelect={selectStudioTab}
        width={size.width}
        hint="Tab/Shift+Tab switch · Click any tab"
        isActive={!props.busy}
      />
    ) : null;

  const renderOverview = () =>
    showTopTabs ? (
      <StudioOverview total={`${connectedCount()} connected`} segments={overviewSegments()} width={size.width} />
    ) : null;

  const renderBreadcrumb = () =>
    isSubStep ? (
      <BreadcrumbBar
        backLabel="Back"
        current={stepTitle()}
        onBack={props.onCancel}
        isActive={!props.busy}
        compact={size.width < 52}
      />
    ) : null;

  const copyUrlPills = (): ActionPill[] => {
    const url = st.authChallenge?.authorizationURL;
    if (!url || !props.onCopyUrl) return [];
    return [
      {
        id: 'copy-url',
        label: 'Copy sign-in URL',
        hint: 'Ctrl+Y',
        tone: 'accent',
        onTrigger: () => props.onCopyUrl?.(url),
      },
    ];
  };

  const canSplitList = () =>
    !props.onboardingStep &&
    isRootListStep &&
    canSplitMasterDetail(Math.max(20, size.width - 4), dialogRows() ?? terminal().rows, 88, 18);

  const canSplitSubStep = () =>
    isSubStep && canSplitMasterDetail(Math.max(20, size.width - 4), dialogRows() ?? terminal().rows, 88, 18);

  const highlightedChoice = createMemo(
    () => props.choices.find(item => item.id === highlightedId()) ?? props.choices[0],
  );

  const renderConnectionSummary = (detailWidth: number) => {
    const muted = () => theme.color('foregroundMuted');
    const integration = props.integrationFor(st.providerId);
    const targetAccId = st.accountId ?? st.connectedAccountId;
    const acc = targetAccId ? client.listAccounts().find(a => a.id === targetAccId) : undefined;
    const isActiveAcc = acc ? client.status().activeAccount?.id === acc.id : false;
    const linked = integration
      ? client.listAccounts().filter(a => a.providerId === integration.provider.id && a.status !== 'logged-out')
      : [];
    const modelsCount = acc ? client.cachedModels(acc.id).length : 0;
    const highlighted = highlightedChoice();
    const wrapWidth = Math.max(16, detailWidth - 2);

    const stepNote = () => {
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
          return `Current alias: ${safeText(acc?.alias ?? st.providerLabel ?? '')}. Renaming updates only the display label.`;
        case 'confirm':
          return st.pendingAction === 'remove'
            ? 'Removes this account entry and deletes its local credential. Revoke remote API keys in the provider console.'
            : 'Signs out by deleting the local credential. Revoke remote API keys in the provider console if needed.';
        case 'confirm-remove-provider':
          return `Removes [model_providers.${safeText(st.providerId ?? '')}] from ~/.cosmew/config.toml and clears local credentials.`;
        default:
          return 'Credentials are stored securely in your OS keyring.';
      }
    };

    const summaryRows: StudioMetaRow[] = [];
    if (st.step === 'done' && st.verificationSummary) {
      summaryRows.push({label: 'Status', value: st.verificationSummary, tone: 'success'});
    } else if (acc) {
      const statusMeta = accountStatusMeta(acc.status, isActiveAcc);
      summaryRows.push({label: 'Status', value: statusMeta.label, tone: statusMeta.tone});
      summaryRows.push({
        label: 'Auth',
        value: acc.credential.kind === 'env' ? `env ($${acc.credential.name})` : acc.credential.kind,
      });
    } else {
      summaryRows.push({
        label: 'Status',
        value: linked.length ? `✔ ${linked.length} connected account(s)` : 'Not connected yet',
        tone: linked.length ? 'success' : 'foregroundMuted',
      });
    }
    if (integration?.provider.baseURL) {
      summaryRows.push({label: 'Endpoint', value: integration.provider.baseURL});
    }
    if (acc) {
      summaryRows.push({label: 'Cached models', value: String(modelsCount)});
    }
    const catalogText = providerCatalogLabel(integration);
    if (catalogText) {
      summaryRows.push({label: 'Catalog', value: catalogText});
    }
    const envVarsText = providerEnvVarsLabel(integration);
    if (envVarsText) {
      summaryRows.push({label: 'Env vars', value: envVarsText});
    }
    if (st.authChallenge?.userCode) {
      summaryRows.push({label: 'Code', value: st.authChallenge.userCode, tone: 'accent'});
    }

    return (
      <Box flexDirection="column" width={detailWidth} minWidth={0}>
        <Text bold color={ui.color('rule')} wrap="truncate-end">
          {safeText(st.providerLabel ?? integration?.provider.name ?? st.providerId ?? 'Connection summary')}
        </Text>
        <StudioSection title="Connection details" width={detailWidth} divider marginTop={1}>
          <StudioMetaGrid width={detailWidth} rows={summaryRows} />
        </StudioSection>
        <Show when={integration?.methods.length}>
          <StudioSection title="Sign-in methods" width={detailWidth} marginTop={1}>
            <For each={integration!.methods}>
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
        <StudioSection title="Guidance" width={detailWidth} marginTop={1}>
          <For each={wrapText(stepNote(), wrapWidth)}>{line => <TextLine>{line}</TextLine>}</For>
        </StudioSection>
        <Box marginTop={1} flexDirection="column" minWidth={0}>
          <TextLine color={muted()}>OS Keyring security: secrets are never stored in plaintext config.</TextLine>
        </Box>
      </Box>
    );
  };

  const renderSubStepDetail = (detailWidth: number) =>
    isCustomStep ? (
      <CustomProviderSummaryCard
        state={st}
        width={detailWidth}
        hasCustomApiKey={props.hasCustomApiKey}
        highlightedOption={highlightedChoice()}
      />
    ) : (
      renderConnectionSummary(detailWidth)
    );

  const inspectorActions = createMemo<InspectorActionItem[]>(() => {
    const item = highlightedChoice();
    const list: InspectorActionItem[] = [];
    if (item && !item.disabled) {
      list.push({
        id: 'select',
        label:
          st.step === 'provider'
            ? item.id === '__custom'
              ? 'Set up custom provider'
              : `Configure ${safeText(item.label).replace(/^✓\s+/, '')}`
            : `Manage ${safeText(item.label)}`,
        tone: 'accent',
        hint: 'Enter',
        onTrigger: () => {
          if (!props.busy) props.onActivate(item.id);
        },
      });
    }
    if (props.onSwitchView) {
      list.push({
        id: 'switch-view',
        label: st.step === 'provider' ? 'View connected accounts' : 'Connect a new provider',
        hint: 'Ctrl+A',
        onTrigger: () => props.onSwitchView!(st.step === 'provider' ? 'accounts' : 'provider'),
      });
    }
    return list;
  });

  const focus = useMasterDetailFocus({
    enabled: canSplitList,
    actions: inspectorActions,
    isInputBusy: () => props.busy,
  });

  createKeybindings(
    {
      Tabs: {
        'tabs:next': stroke => {
          if (stroke.key === 'right') return false;
          if (!props.onSwitchView) return false;
          props.onSwitchView(st.step === 'provider' ? 'accounts' : 'provider');
        },
        'tabs:previous': stroke => {
          if (stroke.key === 'left') return false;
          if (!props.onSwitchView) return false;
          props.onSwitchView(st.step === 'provider' ? 'accounts' : 'provider');
        },
      },
    },
    {
      isActive: () => showTopTabs && !props.busy && !focus.detailFocused(),
    },
  );

  const rootFooterItems = createMemo<readonly FooterActionItem[]>(() => {
    const isSplit = canSplitList();
    if (isSplit && focus.detailFocused()) {
      return [
        {id: 'nav', keys: '↑/↓', label: 'action'},
        {
          id: 'run',
          keys: 'Enter',
          label: 'run',
          onTrigger: () => focus.invokeAction(focus.actionCursor()),
        },
        {
          id: 'back',
          keys: '←/Esc',
          label: 'back',
          onTrigger: () => focus.focusMaster(),
        },
      ];
    }
    const isProvider = st.step === 'provider';
    const hasCancelBack = Boolean(props.dialogProps.onCancel) || !isProvider;
    const narrow = size.width < 52;
    const item = highlightedChoice();
    const list: FooterActionItem[] = [
      {
        id: 'select',
        keys: 'Enter',
        label: isProvider ? 'select' : 'manage',
        disabled: !item || Boolean(item.disabled),
        onTrigger: () => {
          const current = highlightedChoice();
          if (current && !current.disabled && !props.busy) props.onActivate(current.id);
        },
      },
    ];
    if (props.onSwitchView) {
      list.push({
        id: 'switch',
        keys: 'Ctrl+A',
        label: isProvider ? (narrow ? 'accts' : 'accounts') : narrow ? 'prov' : 'providers',
        onTrigger: () => {
          if (!props.busy) props.onSwitchView?.(isProvider ? 'accounts' : 'provider');
        },
      });
    }
    if (isSplit && inspectorActions().length > 0) {
      list.push({
        id: 'actions',
        keys: '→',
        label: 'actions',
        onTrigger: () => focus.focusDetail(0),
      });
    }
    list.push({
      id: 'cancel',
      keys: 'Esc',
      label: narrow ? '' : hasCancelBack ? 'back' : 'close',
      onTrigger: () => {
        if (!props.busy) props.onCancel();
      },
    });
    return list;
  });

  const subStepListFooterItems = createMemo<readonly FooterActionItem[]>(() => {
    const item = highlightedChoice();
    const selectLabel =
      st.step === 'confirm' || st.step === 'confirm-remove-provider'
        ? 'confirm'
        : st.step === 'custom-protocol' || st.step === 'custom-auth'
          ? 'next'
          : 'select';
    const backLabel = st.step === 'done' ? 'close' : 'back';
    return [
      {id: 'nav', keys: '↑/↓', label: 'move'},
      {
        id: 'select',
        keys: 'Enter',
        label: selectLabel,
        disabled: !item || Boolean(item.disabled),
        onTrigger: () => {
          const current = highlightedChoice();
          if (current && !current.disabled && !props.busy) props.onActivate(current.id);
        },
      },
      {
        id: 'back',
        keys: 'Esc',
        label: backLabel,
        onTrigger: () => {
          if (!props.busy) props.onCancel();
        },
      },
    ];
  });

  const subStepEntryFooterItems = createMemo<readonly FooterActionItem[]>(() => {
    const list: FooterActionItem[] = [];
    const authUrl = st.authChallenge?.authorizationURL;
    if (authUrl && props.onCopyUrl) {
      list.push({
        id: 'copy-url',
        keys: 'Ctrl+Y',
        label: 'copy URL',
        onTrigger: () => {
          if (!props.busy) props.onCopyUrl?.(authUrl);
        },
      });
    }
    const submitLabel =
      st.step === 'secret'
        ? 'save to keyring'
        : st.step === 'oauth'
          ? 'submit'
          : st.step === 'env' || st.step === 'rename' || st.step === 'custom-models-manual'
            ? 'save'
            : 'next';
    list.push({id: 'submit', keys: 'Enter', label: submitLabel});
    list.push({
      id: 'back',
      keys: 'Esc',
      label: st.step === 'oauth' ? 'cancel' : 'back',
      onTrigger: () => {
        if (!props.busy) props.onCancel();
      },
    });
    return list;
  });

  const distinctChoiceGroups = createMemo(() => {
    const groups = new Set<string>();
    for (const item of props.choices) {
      if (item.group) groups.add(item.group);
    }
    return groups.size;
  });

  if (st.step === 'custom-models-pick') {
    return (
      <CustomModelsPickView
        title={stepTitle()}
        dialogProps={props.dialogProps}
        state={st}
        hasCustomApiKey={props.hasCustomApiKey}
        busy={props.busy}
        onboardingStep={onboardingPicker.step}
        visibleRows={onboardingPicker.visibleRows}
        footer={onboardingPicker.footer}
        hint={props.hintFor('custom-models-pick')}
        message={props.message}
        models={st.custom.fetchedModels}
        onCancel={props.onCancel}
        onSelectId={id => {
          if (!props.busy) props.onActivate(id);
        }}
      />
    );
  }

  if (st.step === 'busy') {
    const pills = copyUrlPills();
    return (
      <Dialog
        title={copy().connecting}
        {...props.dialogProps}
        step={props.onboardingStep}
        onClose={props.onboardingStep ? undefined : props.onCancel}
        message={props.message}
      >
        {info()}
        <Show when={!props.onboardingStep && pills.length > 0}>
          <PillBar items={pills} isActive compact={size.width < 52} />
        </Show>
        <Show when={st.authChallenge?.authorizationURL} fallback={<KeyHint keys="Esc" label={copy().cancel} />}>
          <KeyHint keys="c / Ctrl+Y" label={copy().copyUrl} />
        </Show>
      </Dialog>
    );
  }

  if (props.choices.length || st.step === 'accounts') {
    const searchable = st.step === 'provider' || st.step === 'accounts';
    const showCatalogCounts = st.step === 'provider' && props.integrations.some(i => i.modelsDev);
    const listVisibleRows = () => {
      const screenBudget = dialogRows();
      if (!props.onboardingStep && fullScreen() && screenBudget) {
        const compactRows = screenBudget < 18;
        const tabRows = showTopTabs ? 1 + (size.width >= 56 ? 1 : 0) : 0;
        const overviewRows = showTopTabs
          ? size.width < 52 && brokenAccountCount() > 0
            ? 2
            : size.width < 44
              ? 2
              : 1
          : 0;
        const breadcrumbRows = isSubStep ? 1 : 0;
        const infoIntegration = ['method', 'secret', 'env'].includes(st.step)
          ? props.integrationFor(st.providerId)
          : undefined;
        const infoRows =
          (infoIntegration?.modelsDev
            ? 1 + (size.width < 60 ? 1 : 0) + (infoIntegration.modelsDev.env.length > 0 ? 1 : 0)
            : 0) +
          (st.step === 'done' && st.verificationSummary ? 1 : 0) +
          (st.step === 'confirm' || st.step === 'confirm-remove-provider' ? 1 : 0);
        const showsSearch = searchable && (st.step === 'provider' || props.choices.length > 8);
        const searchRows = showsSearch ? (compactRows ? 1 : 3) : 0;
        const messageRows = props.message ? 1 : 0;
        const footerRows = (!compactRows ? 1 : 0) + 1;
        const groupAndOverflow = Math.min(compactRows ? 2 : 3, distinctChoiceGroups()) + (compactRows ? 1 : 2);
        const chrome =
          2 +
          tabRows +
          overviewRows +
          breadcrumbRows +
          infoRows +
          searchRows +
          messageRows +
          footerRows +
          groupAndOverflow;
        const computed = Math.max(2, screenBudget - chrome);
        return props.dialogProps.visibleRows !== undefined ? Math.min(size.visibleRows, computed) : computed;
      }
      return showCatalogCounts && terminal().rows < 18
        ? Math.min(onboardingPicker.visibleRows ?? 8, Math.max(2, terminal().rows - (showTopTabs ? 13 : 12)))
        : (onboardingPicker.visibleRows ?? size.visibleRows);
    };
    const initialListItem =
      st.step === 'confirm' || st.step === 'confirm-remove-provider'
        ? 'cancel'
        : st.step === 'custom-protocol'
          ? st.custom.protocol
          : st.step === 'custom-auth'
            ? st.custom.authChoice
            : undefined;

    if (showTopTabs || canSplitList()) {
      const savedRootSelection = router.selections.get(selectionKey);
      const rootInitialCursor = Math.max(
        0,
        props.choices.findIndex(item => item.id === savedRootSelection),
      );
      const renderInspector = (detailWidth: number) => {
        const item = highlightedChoice();
        if (!item) {
          return (
            <Box flexDirection="column" width={detailWidth} minWidth={0}>
              <TextLine color={theme.color('foregroundMuted')}>
                {st.step === 'accounts'
                  ? 'No connected accounts yet. Switch to providers to sign in.'
                  : 'Select an AI provider to view authentication methods and connect.'}
              </TextLine>
              <InspectorActions
                actions={inspectorActions()}
                focused={focus.detailFocused()}
                cursor={focus.actionCursor()}
                onInvoke={idx => focus.invokeAction(idx)}
              />
            </Box>
          );
        }
        if (st.step === 'provider') {
          if (item.id === '__custom') {
            const customMetaRows: StudioMetaRow[] = [
              {label: 'Protocols', value: 'OpenAI chat / responses · Anthropic'},
              {label: 'Auth', value: 'API key (OS keyring) · Env var · None'},
              {label: 'Config', value: '~/.cosmew/config.toml'},
            ];
            return (
              <Box flexDirection="column" width={detailWidth} minWidth={0}>
                <Text bold color={ui.color('rule')} wrap="truncate-end">
                  Custom OpenAI / Anthropic provider
                </Text>
                <StudioSection title="Provider details" width={detailWidth} divider marginTop={1}>
                  <StudioMetaGrid width={detailWidth} rows={customMetaRows} />
                </StudioSection>
                <Box marginTop={1} flexDirection="column" minWidth={0}>
                  <For
                    each={wrapText(
                      'Connect self-hosted gateways, LiteLLM, vLLM, 9router, or corporate endpoints. API keys stay inside your OS keyring or environment variable reference.',
                      Math.max(16, detailWidth - 2),
                    )}
                  >
                    {line => <TextLine>{line}</TextLine>}
                  </For>
                </Box>
                <InspectorActions
                  actions={inspectorActions()}
                  focused={focus.detailFocused()}
                  cursor={focus.actionCursor()}
                  onInvoke={idx => focus.invokeAction(idx)}
                />
              </Box>
            );
          }
          const integration = props.integrationFor(item.id);
          const linked = integration
            ? allAccounts().filter(a => a.providerId === integration.provider.id && a.status !== 'logged-out')
            : [];
          const providerMetaRows: StudioMetaRow[] = [
            {
              label: 'Status',
              value: linked.length ? `✔ ${linked.length} connected account(s)` : 'Not connected yet',
              tone: linked.length ? 'success' : 'foregroundMuted',
            },
            {label: 'Endpoint', value: integration?.provider.baseURL ?? ''},
            {label: 'Catalog', value: providerCatalogLabel(integration)},
            {label: 'Env vars', value: providerEnvVarsLabel(integration)},
          ];
          return (
            <Box flexDirection="column" width={detailWidth} minWidth={0}>
              <Text bold color={ui.color('rule')} wrap="truncate-end">
                {safeText(integration?.provider.name ?? item.label)}
              </Text>
              <StudioSection title="Provider details" width={detailWidth} divider marginTop={1}>
                <StudioMetaGrid width={detailWidth} rows={providerMetaRows} />
              </StudioSection>
              <StudioSection title="Sign-in methods" width={detailWidth} marginTop={1}>
                <Show
                  when={integration?.methods.length}
                  fallback={<TextLine color={theme.color('foregroundMuted')}>• API key</TextLine>}
                >
                  <For each={integration!.methods}>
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
                actions={inspectorActions()}
                focused={focus.detailFocused()}
                cursor={focus.actionCursor()}
                onInvoke={idx => focus.invokeAction(idx)}
              />
            </Box>
          );
        }
        const acc = allAccounts().find(a => a.id === item.id);
        const provider = acc ? props.integrationFor(acc.providerId)?.provider : undefined;
        const modelsCount = acc ? client.cachedModels(acc.id).length : 0;
        const isActiveAcc = acc ? client.status().activeAccount?.id === acc.id : false;
        const needsReauth = acc ? isBrokenAccountStatus(acc.status) : false;
        const statusMeta = acc
          ? accountStatusMeta(acc.status, isActiveAcc)
          : {label: 'Unknown', tone: 'foregroundMuted' as const};
        const accountMetaRows: StudioMetaRow[] = [
          {label: 'Status', value: statusMeta.label, tone: statusMeta.tone},
          {label: 'Provider', value: provider?.name ?? acc?.providerId ?? ''},
          ...(acc
            ? [
                {
                  label: 'Auth',
                  value: acc.credential.kind === 'env' ? `env ($${acc.credential.name})` : acc.credential.kind,
                },
                {label: 'Cached models', value: String(modelsCount)},
              ]
            : []),
          ...(provider?.baseURL ? [{label: 'Endpoint', value: provider.baseURL}] : []),
        ];
        return (
          <Box flexDirection="column" width={detailWidth} minWidth={0}>
            <Text bold color={ui.color('rule')} wrap="truncate-end">
              {safeText(acc?.alias ?? item.label)}
            </Text>
            <StudioSection title="Account details" width={detailWidth} divider marginTop={1}>
              <StudioMetaGrid width={detailWidth} rows={accountMetaRows} />
            </StudioSection>
            <Show when={needsReauth && acc}>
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
                    width={Math.max(16, detailWidth - 2)}
                  />
                </Box>
              )}
            </Show>
            <InspectorActions
              actions={inspectorActions()}
              focused={focus.detailFocused()}
              cursor={focus.actionCursor()}
              onInvoke={idx => focus.invokeAction(idx)}
            />
          </Box>
        );
      };

      return (
        <Dialog
          title={stepTitle()}
          width={size.width}
          visibleRows={size.visibleRows}
          onClose={props.onCancel}
          message={props.message}
          footer={<ClickableFooterBar wrap items={rootFooterItems()} isActive={!props.busy} />}
        >
          <Box
            flexDirection="column"
            width="100%"
            minWidth={0}
            flexGrow={fullScreen() ? 1 : undefined}
            minHeight={fullScreen() ? 0 : undefined}
          >
            <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
              {renderTopTabs()}
              {renderOverview()}
              {info()}
            </Box>
            <MasterDetailPane
              width={Math.max(20, size.width - 4)}
              rows={dialogRows() ?? terminal().rows}
              minSplitWidth={88}
              masterRatio={0.5}
              masterMin={44}
              focus={focus}
              actions={inspectorActions()}
              master={(_masterWidth, _split) => (
                <ListPicker
                  items={props.choices}
                  isActive={!props.busy && !focus.detailFocused()}
                  filterable={searchable}
                  showSearch={st.step === 'provider'}
                  keepDescriptions={showCatalogCounts}
                  placeholder={st.step === 'provider' ? copy().providers : copy().accounts}
                  empty={st.step === 'accounts' ? 'No connected accounts yet.' : undefined}
                  visibleRows={listVisibleRows()}
                  initialCursor={rootInitialCursor}
                  hint={false}
                  onHighlight={item => {
                    router.selections.set(selectionKey, item.id);
                    setHighlightedId(item.id);
                  }}
                  onCancel={props.onCancel}
                  onSelect={item => {
                    if (!props.busy) props.onActivate(item.id);
                  }}
                />
              )}
              detail={renderInspector}
            />
          </Box>
        </Dialog>
      );
    }

    if (canSplitSubStep()) {
      const remember =
        st.step !== 'confirm' &&
        st.step !== 'confirm-remove-provider' &&
        initialListItem !== 'cancel' &&
        props.choices[0]?.id !== 'cancel';
      const initialCursor = Math.max(
        0,
        props.choices.findIndex(
          item => item.id === (initialListItem ?? (remember ? router.selections.get(selectionKey) : undefined)),
        ),
      );
      return (
        <Dialog
          title={stepTitle()}
          width={size.width}
          visibleRows={size.visibleRows}
          onClose={props.onCancel}
          message={props.message}
          footer={<ClickableFooterBar wrap items={subStepListFooterItems()} isActive={!props.busy} />}
        >
          <Box
            flexDirection="column"
            width="100%"
            minWidth={0}
            flexGrow={fullScreen() ? 1 : undefined}
            minHeight={fullScreen() ? 0 : undefined}
          >
            <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
              {renderBreadcrumb()}
              {info()}
            </Box>
            <MasterDetailPane
              width={Math.max(20, size.width - 4)}
              rows={dialogRows() ?? terminal().rows}
              minSplitWidth={88}
              minSplitRows={18}
              masterRatio={0.48}
              masterMin={40}
              arrowFocus={false}
              master={() => (
                <ListPicker
                  items={props.choices}
                  isActive={!props.busy}
                  filterable={false}
                  visibleRows={listVisibleRows()}
                  initialCursor={initialCursor}
                  hint={false}
                  onHighlight={item => {
                    if (remember) router.selections.set(selectionKey, item.id);
                    setHighlightedId(item.id);
                  }}
                  onCancel={props.onCancel}
                  onSelect={item => {
                    if (!props.busy) props.onActivate(item.id);
                  }}
                />
              )}
              detail={renderSubStepDetail}
            />
          </Box>
        </Dialog>
      );
    }

    return (
      <PickerDialog
        title={stepTitle()}
        {...props.dialogProps}
        {...onboardingPicker}
        visibleRows={
          showCatalogCounts && terminal().rows < 18
            ? Math.min(onboardingPicker.visibleRows ?? 8, Math.max(2, terminal().rows - (showTopTabs ? 13 : 12)))
            : onboardingPicker.visibleRows
        }
        filterable={searchable}
        showSearch={st.step === 'provider'}
        keepDescriptions={showCatalogCounts}
        placeholder={st.step === 'provider' ? copy().providers : copy().accounts}
        hint={props.hintFor(st.step)}
        message={props.message}
        items={props.choices}
        rememberSelection={st.step === 'confirm' || st.step === 'confirm-remove-provider' ? false : undefined}
        initialItem={initialListItem}
        onCancel={props.onCancel}
        onSelect={item => {
          if (!props.busy) props.onActivate(item.id);
        }}
      >
        {renderTopTabs()}
        {renderBreadcrumb()}
        {info()}
      </PickerDialog>
    );
  }

  const isSecretStep = st.step === 'secret' || st.step === 'custom-api-key' || st.step === 'oauth';
  const initialValue = st.step === 'env' || st.step === 'rename' ? st.draft : (customInitialValue(st) ?? '');
  const pills = copyUrlPills();

  const renderEntry = (entryWidth?: number) => (
    <TextEntry
      label={connectEntryLabel(st, isVi())}
      width={entryWidth}
      initialValue={initialValue}
      clearOnSubmit={false}
      validate={props.validateInput}
      hidden={isSecretStep}
      revealLast={st.step === 'secret' || st.step === 'custom-api-key' ? 4 : 0}
      stripWhitespace={
        isSecretStep ||
        st.step === 'env' ||
        st.step === 'custom-env' ||
        st.step === 'custom-url' ||
        st.step === 'custom-id'
      }
      maxLength={isSecretStep ? 8192 : 2048}
      allowEmpty={st.step === 'custom-api-key' && Boolean(st.custom.editingId)}
      hint={(isVi() ? VI_STEP_HINTS : STEP_HINTS)[st.step]}
      readClipboard={props.readClipboard}
      onCancel={props.onCancel}
      onSubmit={props.onSubmit}
    />
  );

  if (canSplitSubStep()) {
    return (
      <Dialog
        title={stepTitle()}
        {...props.dialogProps}
        step={props.onboardingStep}
        onClose={props.onCancel}
        message={props.message}
        footer={<ClickableFooterBar wrap items={subStepEntryFooterItems()} isActive={!props.busy} />}
      >
        <Box
          flexDirection="column"
          width="100%"
          minWidth={0}
          flexGrow={fullScreen() ? 1 : undefined}
          minHeight={fullScreen() ? 0 : undefined}
        >
          <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
            {renderBreadcrumb()}
            {info()}
            <Show when={pills.length > 0}>
              <PillBar items={pills} isActive={!props.busy} compact={size.width < 52} />
            </Show>
          </Box>
          <MasterDetailPane
            width={Math.max(20, size.width - 4)}
            rows={dialogRows() ?? terminal().rows}
            minSplitWidth={88}
            minSplitRows={18}
            masterRatio={0.5}
            masterMin={42}
            arrowFocus={false}
            master={masterWidth => renderEntry(masterWidth)}
            detail={renderSubStepDetail}
          />
        </Box>
      </Dialog>
    );
  }

  return (
    <Dialog title={stepTitle()} {...props.dialogProps} step={props.onboardingStep} message={props.message}>
      {renderBreadcrumb()}
      {info()}
      <Show when={!props.onboardingStep && pills.length > 0}>
        <PillBar items={pills} isActive={!props.busy} compact={size.width < 52} />
      </Show>
      {renderEntry()}
    </Dialog>
  );
}
