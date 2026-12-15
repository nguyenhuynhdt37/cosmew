/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {PillBar} from '../../../ui/layout/action-bar';
import {StudioMetaGrid, StudioProblemCard, StudioSection, type StudioMetaRow} from '../../../ui/layout/studio-chrome';
import {TextLine, wrapText} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import type {DependencyDisplayEntry} from '../logic';
import type {SandboxProblem} from '../types';

export interface SandboxDependenciesViewProps {
  sandboxEnabled: boolean;
  busy: boolean;
  wideDashboard: boolean;
  totalRows: number;
  bodyWidth: number;
  leftColWidth: number;
  rightColWidth: number;
  rightContentWidth: number;
  dependencyLines: readonly DependencyDisplayEntry[];
  dependencyProblem: SandboxProblem | undefined;
  sandboxSummaryRows: readonly StudioMetaRow[];
  onOpenModeTab: () => void;
}

export function SandboxDependenciesView(props: SandboxDependenciesViewProps) {
  const {color} = useTheme();
  const ui = useUiTheme();

  const renderDependencyList = (includeProblemCard: boolean) => (
    <Box flexDirection="column" minWidth={0}>
      <Show when={!props.sandboxEnabled}>
        <TextLine color={color('foregroundMuted')}>Sandbox is OFF (host dependency readiness):</TextLine>
      </Show>
      <For each={props.dependencyLines}>
        {line => (
          <Text wrap="wrap" color={line.glyph ? undefined : color(line.tone)}>
            <Show when={line.glyph}>
              <Text color={color(line.tone)}>{`${line.glyph} `}</Text>
            </Show>
            {line.text}
          </Text>
        )}
      </For>
      <Show when={includeProblemCard && props.dependencyProblem}>
        {problem => (
          <Box marginTop={1} flexDirection="column" minWidth={0}>
            <StudioProblemCard
              title={problem().title}
              explanation={problem().explanation}
              tone={problem().tone}
              quickFixLabel="open Mode tab"
              onQuickFix={props.onOpenModeTab}
              isActive={!props.busy}
              width={props.bodyWidth}
            />
          </Box>
        )}
      </Show>
    </Box>
  );

  return (
    <Show when={props.wideDashboard} fallback={renderDependencyList(true)}>
      <Box flexDirection="row" columnGap={3} width="100%" minWidth={0}>
        <Box flexDirection="column" width={props.leftColWidth} minWidth={0} flexShrink={0}>
          {renderDependencyList(false)}
        </Box>
        <Box
          flexDirection="column"
          width={props.rightColWidth}
          minWidth={0}
          flexShrink={0}
          borderLeft
          borderTop={false}
          borderRight={false}
          borderBottom={false}
          borderStyle="single"
          borderColor={ui.color('dim')}
          paddingLeft={2}
        >
          <Text bold color={color('accent')} wrap="truncate-end">
            Sandbox protection guide
          </Text>
          <StudioSection title="Sandbox summary" width={props.rightContentWidth} divider>
            <StudioMetaGrid width={props.rightContentWidth} rows={props.sandboxSummaryRows} />
          </StudioSection>
          <Show when={props.dependencyProblem}>
            {problem => (
              <Box marginTop={props.totalRows >= 28 ? 1 : 0} flexDirection="column" minWidth={0}>
                <StudioProblemCard
                  title={problem().title}
                  explanation={problem().explanation}
                  tone={problem().tone}
                  quickFixLabel="open Mode tab"
                  onQuickFix={props.onOpenModeTab}
                  isActive={!props.busy}
                  width={props.rightContentWidth}
                />
              </Box>
            )}
          </Show>
          <Box marginTop={props.totalRows >= 28 ? 1 : 0} flexDirection="column" minWidth={0}>
            <For
              each={wrapText(
                props.totalRows >= 28
                  ? 'OS sandboxing uses macOS Seatbelt (sandbox-exec) or Linux bubblewrap (bwrap) to confine shell writes to the workspace and trusted directories.'
                  : 'OS sandbox confines writes (Seatbelt / bwrap).',
                props.rightContentWidth,
              )}
            >
              {line => <TextLine>{line}</TextLine>}
            </For>
            <For
              each={wrapText(
                'Always protected: .git, .cosmew, ~/.ssh, ~/.aws, keychain, and private network hosts.',
                props.rightContentWidth,
              )}
            >
              {line => <TextLine color={color('foregroundMuted')}>{line}</TextLine>}
            </For>
          </Box>
          <Box marginTop={props.totalRows >= 28 ? 1 : 0}>
            <PillBar
              isActive={!props.busy}
              items={[
                {
                  id: 'open-mode',
                  label: 'Open Mode tab',
                  tone: 'accent',
                  onTrigger: props.onOpenModeTab,
                },
              ]}
            />
          </Box>
        </Box>
      </Box>
    </Show>
  );
}
