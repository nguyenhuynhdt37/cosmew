import {createEffect, createMemo, type Accessor} from 'solid-js';
import {useBindingLabel} from '../../contexts/keymap';
import {useUiLanguage} from '../../contexts/ui-language';
import {visualRows} from '../../features/composer/logic';
import {computeSideQuestionCardRows} from '../../features/side-question/main';
import {taskNotificationSummary} from '../../features/transcript/model';
import type {useTranscript} from '../../features/transcript/use-transcript';
import type {ShellCore, ShellDiffController, SolidShellProps, UpdateBannerController} from '../types';
import {computeInlineFooterHeight} from './inline-scrollback-math';
import {useInlineScrollback} from './use-inline-scrollback';
import type {ShellSession} from './use-shell-session';
import type {useShellTelemetry} from './use-shell-telemetry';

export interface ShellLayoutOptions {
  core: ShellCore;
  props: SolidShellProps;
  transcript: ReturnType<typeof useTranscript>;
  session: ShellSession;
  shellDiff: ShellDiffController;
  telemetry: ReturnType<typeof useShellTelemetry>;
  updateBanner: UpdateBannerController;
  warning: () => string | undefined;
  scrollBack: Accessor<number>;
  focusedActivity: Accessor<string | undefined>;
}

export function useShellLayout(options: ShellLayoutOptions) {
  const {core, props, transcript, session, shellDiff, telemetry, updateBanner} = options;
  const {theme, status, overlay, display, terminal, fullscreen, ready, detail, notices, plan} = core;
  const {composer, submission, inlineShell, sideQuestion} = session;
  const {language} = useUiLanguage();
  const previousActivityKey = useBindingLabel('Transcript', 'transcript:focusPrevious');
  const nextActivityKey = useBindingLabel('Transcript', 'transcript:focusNext');
  const toggleActivityKey = useBindingLabel('Transcript', 'transcript:toggleItem');

  const inlineScrollback = useInlineScrollback({
    items: () => transcript.items,
    ready,
    theme,
    status,
    heroMetadata: telemetry.heroMetadata,
    updateAvailable: updateBanner.welcomeUpdateHint,
    verbose: telemetry.appliedVerbose,
    showTurnDuration: telemetry.appliedShowTurnDuration,
    model: () => status().selection?.modelId,
    columns: () => terminal().columns,
    terminalRows: () => terminal().terminalRows,
  });

  createEffect(() => {
    display.setTemporaryFullscreen(Boolean(overlay.active?.fullScreen || detail.detailed));
  });

  const homeStageWidth = () => Math.max(64, Math.min(terminal().columns - 4, 92));
  const isHomeStageBase = createMemo(
    () =>
      fullscreen() &&
      !display.inlineActive() &&
      !props.slots?.transcript &&
      !props.slots?.composer &&
      !props.slots?.plan &&
      !props.slots?.status &&
      ready() &&
      telemetry.showHero() &&
      !overlay.active &&
      !detail.detailed &&
      !shellDiff.layout().visible &&
      !submission.busy() &&
      !inlineShell.shellCall() &&
      terminal().columns >= 88 &&
      terminal().rows >= 26,
  );
  const homeStageActive = createMemo(
    () =>
      isHomeStageBase() &&
      !composer.search &&
      !composer.shortcuts &&
      !composer.busy &&
      !sideQuestion.open() &&
      composer.tasks.length === 0 &&
      status().mode === 'chat',
  );
  const composerInputWidth = () => Math.max(1, isHomeStageBase() ? homeStageWidth() - 4 : terminal().columns - 3);

  const toastInTranscript = () => !options.scrollBack() && !composer.search && !props.slots?.transcript;
  createEffect(() => {
    if (!display.inlineActive()) return;
    const cols = Math.max(1, terminal().columns);
    const termRows = Math.max(8, terminal().terminalRows);
    const maxEditorRows = termRows < 16 ? 1 : 6;
    const editorRows = visualRows(composer.draft.value, Math.max(1, cols - 3)).length;
    const currentWarning = options.warning();
    const bannerRows =
      (currentWarning ? currentWarning.split('\n').length : 0) +
      (status().mode !== 'chat' ? 1 : 0) +
      (status().sandbox.enabled && status().sandboxBlockedOperations > 0 ? 1 : 0) +
      (updateBanner.visibleUpdateBanner() ? 1 : 0) +
      (status().sessionTitle ? 1 : 0);
    const noticeRows = notices.notices().length + (toastInTranscript() && !composer.exitKey && composer.toast ? 1 : 0);
    const sideQuestionRows = computeSideQuestionCardRows({
      state: sideQuestion.state(),
      terminalColumns: cols,
      terminalRows: termRows,
      language: language(),
    });
    const height = computeInlineFooterHeight({
      terminalRows: termRows,
      ready: ready(),
      hasInContextOverlay: Boolean(overlay.active && !overlay.active.fullScreen && !detail.detailed),
      overlayId: overlay.active?.id,
      liveItemCount: inlineScrollback.liveItems().length,
      working: submission.busy() || composer.busy || Boolean(inlineShell.shellCall()),
      composerVisualRows: editorRows,
      composerMaxRows: maxEditorRows,
      autocompleteItems: composer.items.length,
      hasShortcuts: composer.shortcuts,
      hasSearch: Boolean(composer.search),
      hasPlan: !props.slots?.plan && plan.todosVisible && (plan.plan?.items.length ?? 0) > 0,
      planSteps: plan.plan?.items.length ?? 0,
      queuedCount: composer.queued.length,
      bannerRows,
      noticeRows,
      sideQuestionRows,
    });
    display.setFooterHeight(height);
  });

  const showContextHeader = createMemo(
    () =>
      fullscreen() &&
      !display.inlineActive() &&
      !props.slots?.transcript &&
      ready() &&
      !telemetry.showHero() &&
      !overlay.active &&
      !detail.detailed &&
      terminal().rows >= 18,
  );
  const userTurnCount = createMemo(
    () => transcript.items.filter(item => item.role === 'user' && !taskNotificationSummary(item.content)).length,
  );
  const activityPhase = createMemo(() => status().phase);
  const animateMascot = () =>
    Boolean(props.animateMascot) && theme.animate && !theme.appearance.animations.reducedMotion;
  const transcriptHint = () =>
    options.focusedActivity() || options.scrollBack()
      ? `${previousActivityKey()}/${nextActivityKey()} focus · ${toggleActivityKey()} toggle`
      : undefined;

  return {
    inlineScrollback,
    homeStageWidth,
    homeStageActive,
    composerInputWidth,
    showContextHeader,
    toastInTranscript,
    userTurnCount,
    activityPhase,
    animateMascot,
    transcriptHint,
  };
}
