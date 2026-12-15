import {createEffect, createMemo, type Accessor} from 'solid-js';
import type {ToolCall} from '@cosmew/contracts';
import type {ClientStatus} from '../contexts/client';
import type {DisplayModeController} from '../contexts/display-mode';
import {useBindingLabel} from '../contexts/keymap';
import type {OverlayRouter} from '../contexts/overlay';
import type {TerminalSize} from '../contexts/terminal-size';
import type {ThemeValue} from '../contexts/theme';
import {visualRows} from '../features/composer/logic';
import type {ComposerController} from '../features/composer/use-composer';
import type {UpdateBannerState} from '../features/composer/status/types';
import type {useNotices} from '../ui/feedback/notices';
import type {usePlan} from '../features/plan/main';
import {taskNotificationSummary} from '../features/transcript/model';
import type {useDetailedTranscript} from '../features/transcript/main';
import type {useTranscript} from '../features/transcript/use-transcript';
import type {WelcomeUpdateHint} from '../features/welcome/types';
import {computeInlineFooterHeight, useInlineScrollback} from './inline-scrollback';
import type {ShellHeroMetadata, SolidShellProps} from './types';

export interface ShellLayoutOptions {
  props: SolidShellProps;
  theme: ThemeValue;
  status: Accessor<ClientStatus>;
  overlay: OverlayRouter;
  display: DisplayModeController;
  terminal: Accessor<TerminalSize>;
  fullscreen: () => boolean;
  ready: Accessor<boolean>;
  detail: ReturnType<typeof useDetailedTranscript>;
  notices: ReturnType<typeof useNotices>;
  plan: ReturnType<typeof usePlan>;
  transcript: ReturnType<typeof useTranscript>;
  composer: ComposerController;
  diffVisible: () => boolean;
  submissionBusy: Accessor<boolean>;
  shellCall: Accessor<ToolCall | undefined>;
  showHero: Accessor<boolean>;
  heroMetadata: Accessor<ShellHeroMetadata | undefined>;
  appliedVerbose: Accessor<boolean>;
  appliedShowTurnDuration: Accessor<boolean>;
  welcomeUpdateHint: Accessor<WelcomeUpdateHint | undefined>;
  visibleUpdateBanner: Accessor<UpdateBannerState | undefined>;
  warning: () => string | undefined;
  scrollBack: Accessor<number>;
  focusedActivity: Accessor<string | undefined>;
}

export function useShellLayout(options: ShellLayoutOptions) {
  const {props, theme, status, overlay, display, terminal, fullscreen, ready, detail, notices, plan, transcript} =
    options;
  const previousActivityKey = useBindingLabel('Transcript', 'transcript:focusPrevious');
  const nextActivityKey = useBindingLabel('Transcript', 'transcript:focusNext');
  const toggleActivityKey = useBindingLabel('Transcript', 'transcript:toggleItem');

  const inlineScrollback = useInlineScrollback({
    items: () => transcript.items,
    ready,
    theme,
    status,
    heroMetadata: options.heroMetadata,
    updateAvailable: options.welcomeUpdateHint,
    verbose: options.appliedVerbose,
    showTurnDuration: options.appliedShowTurnDuration,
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
      options.showHero() &&
      !overlay.active &&
      !detail.detailed &&
      !options.diffVisible() &&
      !options.submissionBusy() &&
      !options.shellCall() &&
      terminal().columns >= 88 &&
      terminal().rows >= 26,
  );
  const homeStageActive = createMemo(
    () =>
      isHomeStageBase() &&
      !options.composer.search &&
      !options.composer.shortcuts &&
      !options.composer.busy &&
      options.composer.tasks.length === 0 &&
      status().mode === 'chat',
  );
  const composerInputWidth = () => Math.max(1, isHomeStageBase() ? homeStageWidth() - 4 : terminal().columns - 3);

  const toastInTranscript = () => !options.scrollBack() && !options.composer.search && !props.slots?.transcript;
  createEffect(() => {
    if (!display.inlineActive()) return;
    const cols = Math.max(1, terminal().columns);
    const termRows = Math.max(8, terminal().terminalRows);
    const maxEditorRows = termRows < 16 ? 1 : 6;
    const editorRows = visualRows(options.composer.draft.value, Math.max(1, cols - 3)).length;
    const currentWarning = options.warning();
    const bannerRows =
      (currentWarning ? currentWarning.split('\n').length : 0) +
      (status().mode !== 'chat' ? 1 : 0) +
      (status().sandbox.enabled && status().sandboxBlockedOperations > 0 ? 1 : 0) +
      (options.visibleUpdateBanner() ? 1 : 0) +
      (status().sessionTitle ? 1 : 0);
    const noticeRows =
      notices.notices().length + (toastInTranscript() && !options.composer.exitKey && options.composer.toast ? 1 : 0);
    const height = computeInlineFooterHeight({
      terminalRows: termRows,
      ready: ready(),
      hasInContextOverlay: Boolean(overlay.active && !overlay.active.fullScreen && !detail.detailed),
      overlayId: overlay.active?.id,
      liveItemCount: inlineScrollback.liveItems().length,
      working: options.submissionBusy() || options.composer.busy || Boolean(options.shellCall()),
      composerVisualRows: editorRows,
      composerMaxRows: maxEditorRows,
      autocompleteItems: options.composer.items.length,
      hasShortcuts: options.composer.shortcuts,
      hasSearch: Boolean(options.composer.search),
      hasPlan: !props.slots?.plan && plan.todosVisible && (plan.plan?.items.length ?? 0) > 0,
      planSteps: plan.plan?.items.length ?? 0,
      queuedCount: options.composer.queued.length,
      bannerRows,
      noticeRows,
    });
    display.setFooterHeight(height);
  });

  const showContextHeader = createMemo(
    () =>
      fullscreen() &&
      !display.inlineActive() &&
      !props.slots?.transcript &&
      ready() &&
      !options.showHero() &&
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
