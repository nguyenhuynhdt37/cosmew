/** @jsxImportSource @opentui/solid */
import {Show, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {ClientStatus, CosmewClient} from '../contexts/client';
import type {OverlayRouter} from '../contexts/overlay';
import type {ThemeValue} from '../contexts/theme';
import type {ComposerController} from '../features/composer';
import {ComposerView} from '../features/composer';
import {DiffSidePanel, type useDiff} from '../features/diff';
import {NoticeLine, Notices, type useNotices} from '../features/notices';
import {Plan, type usePlan} from '../features/plan';
import {StartupGate, type useStartupGate} from '../features/startup-gate';
import {isThinking, transcriptPlainText, type useTranscript} from '../features/transcript';
import {TranscriptViewport} from '../features/transcript/viewport';
import {Welcome, WelcomeHero} from '../features/welcome';
import {heroLayout} from '../../core/features/welcome/hero-logic';
import type {SessionUsageDisplay} from '../../core/features/usage/logic';
import {splitEditorCommand} from '../editor';
import {Box, Spinner, TextLine, spinnerTip} from '../ui';

export interface ShellTranscriptPaneProps {
  slot?: JSX.Element;
  client: CosmewClient;
  theme: ThemeValue;
  overlay: OverlayRouter;
  status: Accessor<ClientStatus>;
  terminal: Accessor<{columns: number; rows: number}>;
  fullscreen: () => boolean;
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
  canUseHero: () => boolean;
  onActivityFocus: (id: string | undefined) => void;
  onScrollBack: (lines: number) => void;
  onExitDetailed: () => void;
  externalEditor: (initial: string, markdown?: boolean) => Promise<string | undefined>;
  suspend?: (work: () => void | Promise<void>) => Promise<void>;
  runSuspended: (work: () => void | Promise<void>) => Promise<boolean>;
  writeTranscript?: (text: string) => void;
  onCommand: (raw: string) => void;
  onSetDiffOpen: (open: boolean) => void;
  onSetDiffFocused: (focused: boolean) => void;
}

export function ShellTranscriptPane(props: ShellTranscriptPaneProps) {
  return (
    <Box
      flexDirection="row"
      flexGrow={props.fullscreen() ? 1 : 0}
      flexShrink={props.fullscreen() ? 1 : 0}
      minHeight={props.overlay.active ? (props.detailed() ? 3 : 1) : props.terminal().rows <= 10 ? 0 : 2}
      overflow={props.fullscreen() ? 'hidden' : undefined}
      visible={!props.overlay.active?.fullScreen}
    >
      {props.slot ?? (
        <Box
          flexDirection="column"
          flexGrow={props.fullscreen() ? 1 : 0}
          flexShrink={props.fullscreen() ? 1 : 0}
          minHeight={props.terminal().rows <= 10 ? 0 : 1}
        >
          <Show when={props.ready()}>
            <TranscriptViewport
              items={props.transcript.items}
              tailStream={props.transcript.tail}
              width={props.mainWidth}
              detailed={props.detailed()}
              verbose={props.verbose()}
              inline={!props.fullscreen()}
              isActive={!props.overlay.active && !props.diffHasFocus()}
              activityKeys={props.detailed() || (!props.composer.draft.value && !props.composer.shortcuts)}
              showSpinner={false}
              showTurnDuration={props.showTurnDuration()}
              model={props.status().selection?.modelId}
              onActivityFocus={props.onActivityFocus}
              onScrollBack={props.onScrollBack}
              onScrollInput={props.transcript.sync}
              footerPrefix={
                props.detailed() && props.textSelection() && !props.overlay.active ? (
                  <TextLine width={props.terminal().columns} wrap="truncate-end" color={props.theme.color('info')}>
                    {props.selectionMessage()}
                  </TextLine>
                ) : undefined
              }
              viewerStatus={props.viewerStatus()}
              working={props.working}
              dialogWaiting={Boolean(
                props.client.listPendingPermissions().length || props.client.listPendingQuestions().length,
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
                  <Notices notices={props.notices.notices()} width={props.mainWidth} />
                  <Show when={props.toastInTranscript() && !props.composer.exitKey && props.composer.toast}>
                    {message => <NoticeLine text={message()} width={props.mainWidth} />}
                  </Show>
                </>
              }
            >
              <Show
                when={
                  props.showHero() &&
                  !props.overlay.active &&
                  !props.composer.shortcuts &&
                  !props.composer.search &&
                  !props.composer.items.length
                }
                fallback={
                  <Box marginTop={1}>
                    <Welcome status={props.status()} width={props.mainWidth} animate={false} />
                  </Box>
                }
              >
                <Box marginTop={heroLayout(props.mainWidth, props.heroRows()) === 'minimal' ? 1 : 0}>
                  <WelcomeHero
                    status={props.status()}
                    width={props.mainWidth}
                    availableRows={props.heroRows()}
                    animate={false}
                    recentSessions={props.heroMetadata()?.recentSessions}
                    skillCount={props.heroMetadata()?.skillCount}
                    mcpConnected={props.heroMetadata()?.mcpConnected}
                    mcpTotal={props.heroMetadata()?.mcpTotal}
                    onCommand={props.canUseHero() ? raw => props.onCommand(raw) : undefined}
                    onResumeSession={
                      props.canUseHero() ? sessionId => props.onCommand(`/resume ${sessionId}`) : undefined
                    }
                  />
                </Box>
              </Show>
            </TranscriptViewport>
          </Show>
          <Show when={!props.ready() && !props.overlay.active}>
            <StartupGate state={props.gate!} width={props.terminal().columns} />
          </Show>
        </Box>
      )}
      <Show when={props.ready() && props.diffVisible && !props.overlay.active}>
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
  composerSlot?: JSX.Element;
  planSlot?: JSX.Element;
  statusSlot?: JSX.Element;
  composer: ComposerController;
  sessionUsage: Accessor<SessionUsageDisplay>;
  toastInTranscript: () => boolean;
  transcriptHint?: string;
  warning?: string;
  verificationChip?: string;
  goalChip?: {label: string; active: boolean};
  activity: Accessor<ReturnType<typeof useTranscript>['items'][number] | undefined>;
  activityTick: Accessor<number>;
  activityPhase: Accessor<ClientStatus['phase']>;
  userTurnCount: Accessor<number>;
  submissionBusy: boolean;
  plan: ReturnType<typeof usePlan>;
}

export function ShellComposerPane(props: ShellComposerPaneProps) {
  return (
    <>
      <Show when={props.status().sessionTitle}>
        <TextLine color={props.theme.color('foregroundMuted')}>{props.status().sessionTitle ?? ''}</TextLine>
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
          transcriptHint={props.transcriptHint}
          warning={props.warning}
          verificationChip={props.verificationChip}
          goalChip={props.goalChip}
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
                    verb={
                      props.activityPhase() === 'streaming'
                        ? 'Responding'
                        : props.activityPhase() === 'reasoning' || isThinking(item())
                          ? 'Thinking'
                          : props.activityPhase() === 'tool'
                            ? 'Running tools'
                            : 'Working'
                    }
                    tip={spinnerTip(props.userTurnCount())}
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
