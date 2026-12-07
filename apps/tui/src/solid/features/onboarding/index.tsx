/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createMemo, createSignal, Switch, Match} from 'solid-js';
import {useClient} from '../../contexts/client';
import {useKeymap} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {ClickableFooterBar, DialogBody, DialogFrame, TextLine, type FooterActionItem} from '../../ui';
import {ConnectDialog} from '../connect';
import {ThemesDialog} from '../themes';
import {isOnboardingStep, nextStep, previousStep, type OnboardingStep} from '../../../core/features/onboarding/logic';
export {isOnboardingStep, nextStep, previousStep, type OnboardingStep} from '../../../core/features/onboarding/logic';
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
      return error();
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
      setError('');
      const targetIndex = steps.indexOf(target);
      const drop = new Set(steps.slice(targetIndex));
      setCompleted(done => done.filter(item => !drop.has(item)));
      return true;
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
export function Onboarding(props: {
  step: OnboardingStep;
  progress?: string;
  finish(): void;
  back?: () => void;
  onExit?: () => void;
  width?: number;
}) {
  return (
    <Switch
      fallback={
        <SecurityNotes
          width={props.width}
          progress={props.progress}
          onContinue={props.finish}
          onBack={props.back}
          onExit={props.onExit}
        />
      }
    >
      <Match when={props.step === 'theme'}>
        <ThemesDialog width={props.width} onboardingStep={props.progress} onOnboardingSelect={props.finish} />
      </Match>
      <Match when={props.step === 'auth'}>
        <ConnectDialog
          width={props.width}
          onboardingStep={props.progress}
          onOnboardingDone={props.finish}
          onCancel={props.back ?? props.onExit}
        />
      </Match>
    </Switch>
  );
}
export function SecurityNotes(props: {
  width?: number;
  progress?: string;
  onContinue(): void;
  onBack?: () => void;
  onExit?: () => void;
}) {
  const terminal = useTerminalSize();
  useKeymap({
    submit: () => props.onContinue(),
    ...(props.onBack || props.onExit
      ? {
          close: () => {
            if (props.onBack) props.onBack();
            else props.onExit?.();
          },
        }
      : {}),
  });
  const footerItems = createMemo<FooterActionItem[]>(() => [
    {id: 'continue', keys: 'Enter', label: 'to continue', onTrigger: () => props.onContinue()},
    ...(props.onBack
      ? [{id: 'back', keys: 'Esc', label: 'back', onTrigger: () => props.onBack?.()}]
      : props.onExit
        ? [{id: 'exit', keys: 'Esc', label: 'exit', onTrigger: () => props.onExit?.()}]
        : []),
  ]);
  return (
    <DialogFrame
      width={props.width ?? terminal().columns}
      header={{title: 'Security notes:', subtitle: props.progress}}
      body={
        <DialogBody>
          <TextLine bold>Cosmew can make mistakes.</TextLine>
          <TextLine>Review edits and commands before approving them.</TextLine>
          <TextLine>Trusted code reduces prompt injection risk.</TextLine>
          <TextLine color="dim">
            Shift+Tab cycles permission mode · Esc stops a turn · /view switches Inline &amp; Fullscreen · ? opens help.
          </TextLine>
        </DialogBody>
      }
      footer={<ClickableFooterBar wrap items={footerItems()} />}
    />
  );
}
