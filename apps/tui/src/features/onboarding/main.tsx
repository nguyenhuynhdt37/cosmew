/** @jsxImportSource @opentui/solid */
import {callClient} from '../../platform/client-call';
import {createMemo, createSignal, Switch, Match} from 'solid-js';
import {useClient} from '../../contexts/client';
import {useKeymap} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {sessionOnlyLanguageNotice, useUiLanguage, useUiText} from '../../contexts/ui-language';
import {ClickableFooterBar, type FooterActionItem} from '../../ui/layout/action-bar';
import {DialogBody, DialogFrame} from '../../ui/dialog/dialog-layout';
import {TextLine} from '../../ui/primitives/text-line';
import {ConnectDialog} from '../connect/main';
import {LanguageDialog} from '../language/main';
import {ThemesDialog} from '../themes/main';
import {isOnboardingStep, nextStep, previousStep, type OnboardingStep} from './logic';
export {isOnboardingStep, nextStep, previousStep, type OnboardingStep} from './logic';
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
export function Onboarding(props: {
  step: OnboardingStep;
  progress?: string;
  languageNotice?: string;
  finish(): void;
  back?: () => void;
  onExit?: () => void;
  width?: number;
}) {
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
export function SecurityNotes(props: {
  width?: number;
  progress?: string;
  onContinue(): void;
  onBack?: () => void;
  onExit?: () => void;
}) {
  const terminal = useTerminalSize();
  const theme = useTheme();
  const copy = useUiText(
    {
      title: 'Security notes:',
      mistakes: 'Cosmew can make mistakes.',
      review: 'Review edits and commands before approving them.',
      trusted: 'Trusted code reduces prompt injection risk.',
      keys: 'Shift+Tab cycles permission mode · Esc stops a turn · /view switches Inline & Fullscreen · ? opens help.',
      continue: 'to continue',
      back: 'back',
      exit: 'exit',
    },
    {
      title: 'Lưu ý bảo mật',
      mistakes: 'Cosmew có thể mắc lỗi.',
      review: 'Xem kỹ thay đổi và lệnh trước khi phê duyệt.',
      trusted: 'Mã nguồn đáng tin cậy giúp giảm nguy cơ bị chèn chỉ dẫn độc hại.',
      keys: 'Shift+Tab đổi chế độ quyền · Esc dừng lượt · /view đổi Inline và Fullscreen · ? mở trợ giúp.',
      continue: 'tiếp tục',
      back: 'quay lại',
      exit: 'thoát',
    },
  );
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
    {id: 'continue', keys: 'Enter', label: copy().continue, onTrigger: () => props.onContinue()},
    ...(props.onBack
      ? [{id: 'back', keys: 'Esc', label: copy().back, onTrigger: () => props.onBack?.()}]
      : props.onExit
        ? [{id: 'exit', keys: 'Esc', label: copy().exit, onTrigger: () => props.onExit?.()}]
        : []),
  ]);
  return (
    <DialogFrame
      width={props.width ?? terminal().columns}
      header={{title: copy().title, subtitle: props.progress}}
      body={
        <DialogBody>
          <TextLine bold>{copy().mistakes}</TextLine>
          <TextLine>{copy().review}</TextLine>
          <TextLine>{copy().trusted}</TextLine>
          <TextLine color={theme.color('foregroundMuted')}>{copy().keys}</TextLine>
        </DialogBody>
      }
      footer={<ClickableFooterBar wrap items={footerItems()} />}
    />
  );
}
