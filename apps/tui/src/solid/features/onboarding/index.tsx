/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createMemo, createSignal, Switch, Match} from 'solid-js';
import {useClient} from '../../contexts/client';
import {useKeymap} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {DialogBody, DialogFrame, KeyHint, TextLine} from '../../ui';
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
  const steps: OnboardingStep[] = [
    ...(inheritedTheme ? [] : (['theme'] as const)),
    ...(!hasAccount || initial.includes('auth') ? (['auth'] as const) : []),
    'security',
  ];
  return {
    steps,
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
export function Onboarding(props: {step: OnboardingStep; progress?: string; finish(): void; width?: number}) {
  return (
    <Switch fallback={<SecurityNotes width={props.width} progress={props.progress} onContinue={props.finish} />}>
      <Match when={props.step === 'theme'}>
        <ThemesDialog width={props.width} onboardingStep={props.progress} onOnboardingSelect={props.finish} />
      </Match>
      <Match when={props.step === 'auth'}>
        <ConnectDialog width={props.width} onboardingStep={props.progress} onOnboardingDone={props.finish} />
      </Match>
    </Switch>
  );
}
export function SecurityNotes(props: {width?: number; progress?: string; onContinue(): void}) {
  const terminal = useTerminalSize();
  useKeymap({submit: () => props.onContinue()});
  return (
    <DialogFrame
      width={props.width ?? terminal().columns}
      header={{title: 'Security notes:', subtitle: props.progress}}
      body={
        <DialogBody>
          <TextLine bold>Cosmew can make mistakes.</TextLine>
          <TextLine>Review edits and commands before approving them.</TextLine>
          <TextLine>Trusted code reduces prompt injection risk.</TextLine>
        </DialogBody>
      }
      footer={<KeyHint keys="Enter" label="to continue" essential />}
    />
  );
}
