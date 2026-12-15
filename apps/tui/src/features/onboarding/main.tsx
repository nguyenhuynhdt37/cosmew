/** @jsxImportSource @opentui/solid */
import {Match, Switch} from 'solid-js';
import {useTerminalSize} from '../../contexts/terminal-size';
import {ConnectDialog} from '../connect/main';
import {LanguageDialog} from '../language/main';
import {ThemesDialog} from '../themes/main';
import type {OnboardingProps} from './types';
import {SecurityNotes} from './views/security-notes';

export {isOnboardingStep, nextStep, previousStep, type OnboardingStep} from './logic';
export {useOnboarding} from './use-onboarding';
export {SecurityNotes} from './views/security-notes';
export type {OnboardingProps, SecurityNotesProps} from './types';

export function Onboarding(props: OnboardingProps) {
  const terminal = useTerminalSize();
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
      <Match when={props.step === 'language'}>
        <LanguageDialog
          width={props.width ?? terminal().columns}
          onboardingStep={props.progress}
          onboarding
          onSelect={props.finish}
          onClose={props.onExit}
        />
      </Match>
      <Match when={props.step === 'theme'}>
        <ThemesDialog
          width={props.width}
          onboardingStep={props.progress}
          onboardingNotice={props.languageNotice}
          onOnboardingSelect={props.finish}
          onOnboardingBack={props.back ?? props.onExit}
        />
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
