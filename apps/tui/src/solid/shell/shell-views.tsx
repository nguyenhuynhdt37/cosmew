/** @jsxImportSource @opentui/solid */
import {Show, type Accessor} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import type {JSX} from '@opentui/solid';
import type {DisplayMode} from '@cosmew/sdk';
import type {ClientStatus, CosmewClient} from '../contexts/client';
import {useInputEnabled} from '../contexts/input-scope';
import type {OverlayRouter} from '../contexts/overlay';
import type {ThemeValue} from '../contexts/theme';
import type {ComposerController, ComposerFooterAction, UpdateBannerState} from '../features/composer';
import {ComposerView} from '../features/composer';
import {DiffSidePanel, type useDiff} from '../features/diff';
import {NoticeLine, Notices, type useNotices} from '../features/notices';
import {Plan, type usePlan} from '../features/plan';
import {StartupGate, type useStartupGate} from '../features/startup-gate';
import {isThinking, transcriptPlainText, type useTranscript} from '../features/transcript';
import type {TranscriptItem} from '../../core/features/transcript/logic';
import {describeActiveProgress} from '../../core/features/transcript/progress';
import {useUiLanguage} from '../contexts/ui-language';
import {TranscriptViewport} from '../features/transcript/viewport';
import {Welcome, WelcomeHero} from '../features/welcome';
import type {WelcomeUpdateHint} from '../../core/features/welcome/types';
import {heroLayout} from '../../core/features/welcome/hero-logic';
import type {SessionUsageDisplay} from '../../core/features/usage/logic';
import {splitEditorCommand} from '../editor';
import {Box, LiveDialog, Spinner, TextLine, spinnerTip} from '../ui';

export interface ShellTranscriptPaneProps {
  slot?: JSX.Element;
  client: CosmewClient;
  theme: ThemeValue;
  overlay: OverlayRouter;
  status: Accessor<ClientStatus>;
  terminal: Accessor<{columns: number; rows: number}>;
  fullscreen: () => boolean;
  displayMode?: Accessor<DisplayMode>;
  inlineScrollbackActive?: Accessor<boolean>;
  liveItems?: Accessor<readonly TranscriptItem[]>;
  ready: Accessor<boolean>;
  detailed: Accessor<boolean>;
  verbose: Accessor<boolean>;
  showTurnDuration: Accessor<boolean>;
  diffHasFocus: () => boolean;
  diffVisible: boolean;
  diffPanelWidth: number;
  mainWidth: number;
  diff: ReturnType<typeof useDiff>;
  transcript: ReturnType<typeof useTranscript>;
  composer: ComposerController;
  notices: ReturnType<typeof useNotices>;
  gate?: ReturnType<typeof useStartupGate>;
  viewerStatus: Accessor<string | undefined>;
  setViewerStatus: (value: string | undefined) => void;
  working: boolean;
  textSelection: Accessor<boolean>;
  selectionMessage: () => string;
  toastInTranscript: () => boolean;
  scrollBack: Accessor<number>;
  showHero: Accessor<boolean>;
  heroRows: () => number;
  heroMetadata: Accessor<
    | {
        recentSessions: ReturnType<typeof import('../../core/features/welcome/hero-logic').selectRecentSessions>;
        skillCount: number;
        mcpConnected: number;
        mcpTotal: number;
      }
    | undefined
  >;
  updateAvailable?: Accessor<WelcomeUpdateHint | undefined>;
  canUseHero: () => boolean;
  animateMascot?: () => boolean;
  onActivityFocus: (id: string | undefined) => void;
  onScrollBack: (lines: number) => void;
  onExitDetailed: () => void;
  externalEditor: (initial: string, markdown?: boolean) => Promise<string | undefined>;
  suspend?: (work: () => void | Promise<void>) => Promise<void>;
  runSuspended: (work: () => void | Promise<void>) => Promise<boolean>;
  writeTranscript?: (text: string) => void;
  onCommand: (raw: string) => void;
  onPrefill?: (text: string) => void;
  onCycleMode?: () => void;
  onSetDiffOpen: (open: boolean) => void;
  onSetDiffFocused: (focused: boolean) => void;
}

function isPrimaryClick(event: MouseEvent): boolean {
  return (
    (event.button === undefined || event.button === 0) &&
    !event.modifiers?.shift &&
    !event.modifiers?.alt &&
    !event.modifiers?.ctrl
  );
}

export function ShellTranscriptPane(props: ShellTranscriptPaneProps) {
  const inputEnabled = useInputEnabled();
  const autocompleteRows = () =>
    props.composer.items.length > 0 ? 1 + Math.min(props.composer.items.length, props.terminal().rows < 16 ? 3 : 5) : 0;
  const toastRows = () => (props.toastInTranscript() && !props.composer.exitKey && props.composer.toast ? 1 : 0);
  const effectiveHeroRows = () => Math.max(1, props.heroRows() - autocompleteRows() - toastRows());
  const animateMascot = () => props.animateMascot?.() ?? false;
  const inlineScrollback = () => Boolean(props.inlineScrollbackActive?.() && !props.detailed());
  const displayedItems = () => (inlineScrollback() && props.liveItems ? props.liveItems() : props.transcript.items);
  const hasInlineNotices = () =>
    props.notices.notices().length > 0 ||
    (props.toastInTranscript() && !props.composer.exitKey && Boolean(props.composer.toast));
  const collapseInlinePane = () =>
    inlineScrollback() &&
    props.ready() &&
    (Boolean(props.overlay.active) || (displayedItems().length === 0 && !hasInlineNotices()));
  const inlineNoticesOnly = () =>
    inlineScrollback() && props.ready() && !props.overlay.active && displayedItems().length === 0 && hasInlineNotices();
  return (
    <Box
      flexDirection="row"
      flexGrow={collapseInlinePane() || inlineNoticesOnly() ? 0 : props.fullscreen() ? 1 : 0}
      flexShrink={collapseInlinePane() || inlineNoticesOnly() ? 0 : props.fullscreen() ? 1 : 0}
      minHeight={
        collapseInlinePane() || inlineNoticesOnly()
          ? 0
          : props.overlay.active && !props.detailed()
            ? 1
            : props.terminal().rows <= 10
              ? 0
              : 2
      }
      maxHeight={collapseInlinePane() ? 0 : undefined}
      overflow={collapseInlinePane() || props.fullscreen() ? 'hidden' : undefined}
      visible={!collapseInlinePane() && (!props.overlay.active?.fullScreen || props.detailed())}
    >
      {props.slot ?? (
        <Box
          flexDirection="column"
          flexGrow={collapseInlinePane() || inlineNoticesOnly() ? 0 : props.fullscreen() ? 1 : 0}
          flexShrink={collapseInlinePane() || inlineNoticesOnly() ? 0 : props.fullscreen() ? 1 : 0}
          minHeight={collapseInlinePane() || inlineNoticesOnly() ? 0 : props.terminal().rows <= 10 ? 0 : 1}
          onMouseDown={() => {
            if (props.diffHasFocus()) props.onSetDiffFocused(false);
          }}
        >
          <Show when={props.ready() && inlineNoticesOnly()}>
            <Box flexDirection="column" width={props.mainWidth} flexShrink={0}>
              <Notices notices={props.notices.notices()} width={props.mainWidth} />
              <Show when={props.toastInTranscript() && !props.composer.exitKey && props.composer.toast}>
                {message => <NoticeLine text={message()} width={props.mainWidth} />}
              </Show>
            </Box>
          </Show>
          <Show when={props.ready() && !collapseInlinePane() && !inlineNoticesOnly()}>
            <TranscriptViewport
              items={displayedItems()}
              tailStream={props.transcript.tail}
              width={props.mainWidth}
              detailed={props.detailed()}
              verbose={props.verbose()}
              inline={!props.fullscreen()}
              isActive={props.detailed() || (!props.overlay.active && !props.diffHasFocus())}
              activityKeys={props.detailed() || (!props.composer.draft.value && !props.composer.shortcuts)}
              showSpinner={false}
              showTurnDuration={props.showTurnDuration()}
              model={props.status().selection?.modelId}
              onActivityFocus={props.onActivityFocus}
              onScrollBack={props.onScrollBack}
              onScrollInput={props.transcript.sync}
              footerPrefix={
                props.detailed() && (props.overlay.active || props.textSelection()) ? (
                  <Box flexDirection="column" width={props.terminal().columns}>
                    <Show when={props.overlay.active}>
                      <TextLine
                        width={props.terminal().columns}
                        wrap="truncate-end"
                        color={props.theme.color('warning')}
                        onMouseDown={event => {
                          if (!inputEnabled() || !isPrimaryClick(event)) return;
                          event.stopPropagation();
                          props.onExitDetailed();
                        }}
                      >
                        {/^(permission|question|plan):/.test(props.overlay.active?.id ?? '')
                          ? '⏸ Decision pending — press Esc or ctrl+o to return to prompt'
                          : '⏸ Dialog open — press Esc or ctrl+o to return to dialog'}
                      </TextLine>
                    </Show>
                    <Show when={props.textSelection()}>
                      <TextLine width={props.terminal().columns} wrap="truncate-end" color={props.theme.color('info')}>
                        {`ℹ ${props.selectionMessage()}`}
                      </TextLine>
                    </Show>
                  </Box>
                ) : undefined
              }
              viewerStatus={props.viewerStatus()}
              working={props.working}
              dialogWaiting={Boolean(
                props.client.listPendingPermissions().length ||
                props.client.listPendingQuestions().length ||
                props.client.pendingPlanApproval(),
              )}
              onExitDetailed={props.onExitDetailed}
              editorName={
                splitEditorCommand(process.env.VISUAL || process.env.EDITOR || '')[0]
                  ?.split(/[\\/]/)
                  .pop() || undefined
              }
              onOpenEditor={() => {
                if (!(process.env.VISUAL || process.env.EDITOR || '').trim()) {
                  props.setViewerStatus('no $VISUAL/$EDITOR set');
                  return;
                }
                void props
                  .externalEditor(transcriptPlainText(props.transcript.snapshot()), true)
                  .catch(() => props.notices.addNotice('Could not open the editor.'));
              }}
              onDumpScrollback={() => {
                if (!props.suspend) {
                  props.notices.addNotice('The conversation is already in the terminal scrollback.');
                  return;
                }
                void props
                  .runSuspended(() => {
                    (
                      props.writeTranscript ??
                      (text => {
                        process.stdout.write(text);
                      })
                    )(`${transcriptPlainText(props.transcript.snapshot())}\n`);
                  })
                  .then(success => {
                    if (success) props.notices.addNotice('Conversation written to the terminal scrollback.');
                  });
              }}
              trailing={
                <>
                  <Show when={props.scrollBack() <= 0 || props.overlay.active || props.detailed()}>
                    <Notices notices={props.notices.notices()} width={props.mainWidth} />
                  </Show>
                  <Show when={props.toastInTranscript() && !props.composer.exitKey && props.composer.toast}>
                    {message => <NoticeLine text={message()} width={props.mainWidth} />}
                  </Show>
                </>
              }
            >
              <Show when={!inlineScrollback()}>
                <Show
                  when={
                    props.showHero() &&
                    !props.overlay.active &&
                    !props.composer.shortcuts &&
                    !props.composer.search &&
                    (!props.composer.items.length || props.heroRows() >= 15)
                  }
                  fallback={
                    <Box marginTop={1}>
                      <Welcome
                        status={props.status()}
                        width={props.mainWidth}
                        updateAvailable={props.updateAvailable?.()}
                        animate={animateMascot()}
                        onCommand={props.canUseHero() ? raw => props.onCommand(raw) : undefined}
                      />
                    </Box>
                  }
                >
                  <Box marginTop={heroLayout(props.mainWidth, effectiveHeroRows()) === 'minimal' ? 1 : 0}>
                    <WelcomeHero
                      status={props.status()}
                      width={props.mainWidth}
                      availableRows={effectiveHeroRows()}
                      displayMode={props.displayMode?.()}
                      updateAvailable={props.updateAvailable?.()}
                      animate={animateMascot()}
                      recentSessions={props.heroMetadata()?.recentSessions}
                      skillCount={props.heroMetadata()?.skillCount}
                      mcpConnected={props.heroMetadata()?.mcpConnected}
                      mcpTotal={props.heroMetadata()?.mcpTotal}
                      onCommand={props.canUseHero() ? raw => props.onCommand(raw) : undefined}
                      onResumeSession={
                        props.canUseHero() ? sessionId => props.onCommand(`/resume ${sessionId}`) : undefined
                      }
                      onPrefill={props.canUseHero() ? props.onPrefill : undefined}
                      onCycleMode={props.canUseHero() ? props.onCycleMode : undefined}
                    />
                  </Box>
                </Show>
              </Show>
            </TranscriptViewport>
          </Show>
          <Show when={!props.ready() && !props.overlay.active}>
            <Show when={props.textSelection()}>
              <Box width={props.terminal().columns} paddingLeft={props.terminal().columns >= 4 ? 2 : 0} flexShrink={0}>
                <TextLine
                  width={Math.max(1, props.terminal().columns - (props.terminal().columns >= 4 ? 2 : 0))}
                  wrap="truncate-end"
                  color={props.theme.color('info')}
                >
                  {`ℹ ${props.selectionMessage()}`}
                </TextLine>
              </Box>
            </Show>
            <Show
              when={props.fullscreen()}
              fallback={<StartupGate state={props.gate!} width={props.terminal().columns} />}
            >
              <LiveDialog rows={Math.max(1, props.terminal().rows - (props.textSelection() ? 1 : 0))}>
                <StartupGate state={props.gate!} width={props.terminal().columns} />
              </LiveDialog>
            </Show>
          </Show>
        </Box>
      )}
      <Show when={props.ready() && props.diffVisible && !props.overlay.active && !props.detailed()}>
        <DiffSidePanel
          report={props.diff.report()}
          width={props.diffPanelWidth}
          height={props.terminal().rows > 0 ? Math.max(1, props.terminal().rows - 6) : undefined}
          isActive={!props.overlay.active && !props.detailed()}
          focused={props.diffHasFocus()}
          onFocus={() => props.onSetDiffFocused(true)}
          onBlur={() => props.onSetDiffFocused(false)}
          onClose={() => {
            props.onSetDiffOpen(false);
            props.onSetDiffFocused(false);
          }}
          onNotice={props.notices.addNotice}
          onChangeBase={base => {
            void props.diff.refresh(base);
          }}
        />
      </Show>
    </Box>
  );
}

export interface ShellComposerPaneProps {
  theme: ThemeValue;
  status: Accessor<ClientStatus>;
  terminal: Accessor<{columns: number; rows: number}>;
  fullscreen: () => boolean;
  displayMode?: Accessor<DisplayMode>;
  hideSessionTitle?: Accessor<boolean>;
  composerSlot?: JSX.Element;
  planSlot?: JSX.Element;
  statusSlot?: JSX.Element;
  composer: ComposerController;
  sessionUsage: Accessor<SessionUsageDisplay>;
  toastInTranscript: () => boolean;
  transcriptHint?: string;
  warning?: string;
  updateBanner?: UpdateBannerState | null;
  textSelection: Accessor<boolean>;
  selectionMessage: () => string;
  goalChip?: {label: string; active: boolean};
  activity: Accessor<ReturnType<typeof useTranscript>['items'][number] | undefined>;
  activityTick: Accessor<number>;
  activityPhase: Accessor<ClientStatus['phase']>;
  userTurnCount: Accessor<number>;
  submissionBusy: boolean;
  plan: ReturnType<typeof usePlan>;
  onFooterAction?: (action: ComposerFooterAction) => void;
  onSandboxClick?: () => void;
  onSessionModeClick?: () => void;
  onWarningClick?: () => void;
  onUpdateClick?: () => void;
  onUpdateDismiss?: () => void;
}

export function ShellComposerPane(props: ShellComposerPaneProps) {
  const {language} = useUiLanguage();
  const inputEnabled = useInputEnabled();
  return (
    <>
      <Show when={props.status().sessionTitle && !props.hideSessionTitle?.()}>
        <TextLine color={props.theme.color('foregroundMuted')}>{props.status().sessionTitle ?? ''}</TextLine>
      </Show>
      <Show when={props.textSelection()}>
        <Box width={props.terminal().columns} paddingLeft={props.terminal().columns >= 4 ? 2 : 0} flexShrink={0}>
          <TextLine
            width={Math.max(1, props.terminal().columns - (props.terminal().columns >= 4 ? 2 : 0))}
            wrap="truncate-end"
            color={props.theme.color('info')}
          >
            {`ℹ ${props.selectionMessage()}`}
          </TextLine>
        </Box>
      </Show>
      <Show when={!props.fullscreen() && props.warning}>
        {text => (
          <Box width={props.terminal().columns} paddingLeft={props.terminal().columns >= 4 ? 2 : 0} flexShrink={0}>
            <TextLine
              width={Math.max(1, props.terminal().columns - (props.terminal().columns >= 4 ? 2 : 0))}
              color={props.theme.color('warning')}
              onMouseDown={
                props.onWarningClick
                  ? event => {
                      if (!inputEnabled() || !isPrimaryClick(event)) return;
                      event.stopPropagation();
                      props.onWarningClick?.();
                    }
                  : undefined
              }
            >
              {text()
                .split('\n')
                .map(line => `⚠ ${line}`)
                .join('\n')}
            </TextLine>
          </Box>
        )}
      </Show>
      {props.composerSlot ?? (
        <ComposerView
          controller={props.composer}
          usage={props.sessionUsage()}
          toastInTranscript={props.toastInTranscript()}
          width={props.terminal().columns}
          maxRows={props.fullscreen() && props.terminal().rows < 16 ? 1 : 6}
          showHints={!props.fullscreen() || props.terminal().rows >= 12}
          fullscreen={props.fullscreen()}
          displayMode={props.displayMode?.()}
          transcriptHint={props.transcriptHint}
          warning={props.warning}
          updateBanner={props.updateBanner}
          goalChip={props.goalChip}
          onFooterAction={props.onFooterAction}
          onSandboxClick={props.onSandboxClick}
          onSessionModeClick={props.onSessionModeClick}
          onWarningClick={props.onWarningClick}
          onUpdateClick={props.onUpdateClick}
          onUpdateDismiss={props.onUpdateDismiss}
          activity={
            <Show when={props.activity()}>
              {item => (
                <Box flexDirection="column">
                  <Spinner
                    startedAt={item().startedAt}
                    animationTime={props.activityTick}
                    tokens={item().usage?.outputTokens ?? undefined}
                    effort={props.status().reasoningEffort ?? undefined}
                    thinking={props.activityPhase() === 'reasoning' || isThinking(item())}
                    verb={describeActiveProgress(item(), props.activityPhase(), isThinking(item()), language()).verb}
                    tip={spinnerTip(props.userTurnCount(), language())}
                    width={props.terminal().columns}
                  />
                  <Show when={!props.planSlot && props.submissionBusy && props.plan.todosVisible}>
                    <Plan plan={props.plan.plan} width={props.terminal().columns} />
                  </Show>
                </Box>
              )}
            </Show>
          }
        />
      )}
      {props.statusSlot}
    </>
  );
}
