import {createMemo, createSignal} from 'solid-js';
import {useClient} from '../../contexts/client';
import {sessionOnlyLanguageNotice, useUiLanguage, useUiText} from '../../contexts/ui-language';
import {callClient} from '../../platform/client-call';
import {isOnboardingStep, nextStep, previousStep, type OnboardingStep} from './logic';

export function useOnboarding() {
  const client = useClient();
  const {language} = useUiLanguage();
  const saved = client.onboardingState();
  const hasAccount = client.listAccounts().some(account => account.status !== 'logged-out');
  const initial = saved?.completed.filter(isOnboardingStep) ?? [];
  const hasLanguageStep =
    initial.includes('language') || (!!saved && initial.length === 0 && !saved.hasStoredTheme && !hasAccount);
  const inheritedTheme = !!saved && hasAccount && saved.hasStoredTheme && !initial.includes('theme');
  if (inheritedTheme) initial.push('theme');
  const [failed, setFailed] = createSignal(false);
  const [languageSessionOnly, setLanguageSessionOnly] = createSignal(false);
  const saveError = useUiText(
    'Could not save onboarding progress. Press Enter to try again.',
    'Không lưu được tiến độ thiết lập. Nhấn Enter để thử lại.',
  );
  const [saving, setSaving] = createSignal(false);
  const [completed, setCompleted] = createSignal(initial);
  const step = createMemo(() => (saved ? nextStep(completed(), hasAccount, hasLanguageStep) : undefined));
  const steps: OnboardingStep[] = [
    ...(hasLanguageStep ? (['language'] as const) : []),
    ...(inheritedTheme ? [] : (['theme'] as const)),
    ...(!hasAccount || initial.includes('auth') ? (['auth'] as const) : []),
    'security',
  ];
  const canGoBack = () => {
    const current = step();
    return Boolean(current && previousStep(steps, current));
  };

  return {
    steps,
    get step() {
      return step();
    },
    get error() {
      return failed() ? saveError() : '';
    },
    get languageNotice() {
      return languageSessionOnly() ? sessionOnlyLanguageNotice(language()) : undefined;
    },
    get canGoBack() {
      return canGoBack();
    },
    back(fromTrust = false) {
      const current = step();
      if (!saved || saving()) return false;
      if (!current && !fromTrust) return false;
      const target = previousStep(steps, current);
      if (!target) return false;
      setFailed(false);
      const targetIndex = steps.indexOf(target);
      const drop = new Set(steps.slice(targetIndex));
      setCompleted(done => done.filter(item => !drop.has(item)));
      return true;
    },
    async finish() {
      const current = step();
      if (!current || saving()) return;
      setSaving(true);
      setFailed(false);
      try {
        if (current === 'language') setLanguageSessionOnly(client.appearanceNotices().length > 0);
        if (current === 'security' && hasAccount) {
          if (inheritedTheme) await callClient(client, 'completeOnboardingStep', 'theme');
          await callClient(client, 'completeOnboardingStep', 'auth');
        }
        await callClient(client, 'completeOnboardingStep', current);
        setCompleted(done => [...done, current]);
      } catch {
        setFailed(true);
      } finally {
        setSaving(false);
      }
    },
  };
}
