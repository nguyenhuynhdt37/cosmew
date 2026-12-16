import {callClient} from '../../platform/client-call';
import {defaultEnvKeyForProvider} from './providers';
import {describeProviderError} from './auth-flow';
import type {ConnectProviderState, ConnectStep} from './types';
import type {AuthFlowContext} from './view-types';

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
  // Chỉ tái sử dụng kiểm tra không tính phí hiện có (tuyệt đối không gọi probe sinh văn bản tốn phí lúc /login).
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
