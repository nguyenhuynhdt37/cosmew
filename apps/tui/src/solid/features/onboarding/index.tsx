/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createMemo, createSignal, Switch, Match} from 'solid-js';
import {useClient} from '../../contexts/client';
import {useKeymap} from '../../contexts/keymap';
import {useTheme} from '../../contexts/theme';
import {Box, Panel, TextLine} from '../../ui';
import {ConnectDialog} from '../connect';
import {ThemesDialog} from '../themes';
import {isOnboardingStep, nextStep, type OnboardingStep} from '../../../core/features/onboarding/logic';
export {isOnboardingStep, nextStep, type OnboardingStep} from '../../../core/features/onboarding/logic';
export function useOnboarding() {
  const client = useClient();
  const saved = client.onboardingState();
  const hasAccount = client.listAccounts().some(account => account.status !== 'logged-out');
  const initial = saved?.completed.filter(isOnboardingStep) ?? [];
  const inheritedTheme = !!saved && hasAccount && saved.hasStoredTheme && !initial.includes('theme');
  if (inheritedTheme) initial.push('theme');
  const [error, setError] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const [completed, setCompleted] = createSignal(initial);
  const step = createMemo(() => (saved ? nextStep(completed(), hasAccount) : undefined));
  return {
    get step() {
      return step();
    },
    get error() {
      return error();
    },
    async finish() {
      const current = step();
      if (!current || saving()) return;
      setSaving(true);
      setError('');
      try {
        if (current === 'security' && hasAccount) {
          if (inheritedTheme) await callClient(client, 'completeOnboardingStep', 'theme');
          await callClient(client, 'completeOnboardingStep', 'auth');
        }
        await callClient(client, 'completeOnboardingStep', current);
        setCompleted(done => [...done, current]);
      } catch {
        setError('Could not save onboarding progress. Press Enter to try again.');
      } finally {
        setSaving(false);
      }
    },
  };
}
export function Onboarding(props: {step: OnboardingStep; finish(): void; width?: number}) {
  return (
    <Switch fallback={<SecurityNotes width={props.width} onContinue={props.finish} />}>
      <Match when={props.step === 'theme'}>
        <ThemesDialog width={props.width} onOnboardingSelect={props.finish} />
      </Match>
      <Match when={props.step === 'auth'}>
        <ConnectDialog width={props.width} onOnboardingDone={props.finish} />
      </Match>
    </Switch>
  );
}
export function SecurityNotes(props: {width?: number; onContinue(): void}) {
  const {color} = useTheme();
  useKeymap({submit: () => props.onContinue()});
  return (
    <Panel width={props.width} ruleStyle="dialog" title="Security notes:">
      <Box height={1} />
      <TextLine bold>Cosmew can make mistakes.</TextLine>
      <TextLine>Review Cosmew’s actions, especially when it runs code.</TextLine>
      <Box height={1} />
      <TextLine>Due to prompt injection risks, use Cosmew only with code you trust.</TextLine>
      <Box height={1} />
      <TextLine color={color('foregroundMuted')}>Enter to continue</TextLine>
    </Panel>
  );
}
