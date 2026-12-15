/** @jsxImportSource @opentui/solid */
import {createMemo, For, Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {InspectorActions, MasterDetailPane, type InspectorActionItem} from '../../../ui/layout/master-detail';
import {StudioMetaGrid, StudioProblemCard, StudioSection, type StudioMetaRow} from '../../../ui/layout/studio-chrome';
import {TextLine, wrapText} from '../../../ui/primitives/text-line';
import type {MasterDetailFocusController} from '../../../ui/layout/master-detail';
import {OptionList} from '../../../ui/input/option-list';
import {activeSandboxMode, SANDBOX_MODES} from '../logic';
import {sandboxOptionSummary} from '../presentation';
import type {SandboxSnapshot} from '../types';

export interface SandboxOptionsPaneProps {
  width: number;
  rows: number;
  tab: number;
  cursor: number;
  busy: boolean;
  sandbox: SandboxSnapshot;
  focus: MasterDetailFocusController;
  inspectorActions: readonly InspectorActionItem[];
  protectionMatrixRows: readonly StudioMetaRow[];
  onCursorChange: (next: number) => void;
}

export function SandboxOptionsPane(props: SandboxOptionsPaneProps) {
  const {color} = useTheme();

  const selectableItems = createMemo(() => {
    const activeTab = props.tab;
    const current = props.sandbox;
    if (activeTab === 0) {
      const activeIndex = activeSandboxMode(current);
      return SANDBOX_MODES.map((mode, at) => {
        const isCurrent = activeIndex === at;
        const statusTone = at === 2 ? 'foregroundMuted' : 'success';
        return {
          id: `mode:${at}`,
          label: `${mode.label}${isCurrent ? ' (active)' : ''}`,
          content: () => (
            <Text wrap="wrap">
              {mode.label}
              <Show when={isCurrent}>
                <Text color={color(statusTone)}>{' (active)'}</Text>
              </Show>
            </Text>
          ),
          numbered: false,
        };
      });
    }
    if (activeTab === 2) {
      return ['Allow unsandboxed fallback', 'Strict sandbox mode'].map((label, at) => {
        const isCurrent = current.allowUnsandboxedCommands === (at === 0);
        const statusTone = at === 0 ? 'warning' : 'success';
        return {
          id: `override:${at}`,
          label: `${label}${isCurrent ? ' (active)' : ''}`,
          content: () => (
            <Text wrap="wrap">
              {label}
              <Show when={isCurrent}>
                <Text color={color(statusTone)}>{' (active)'}</Text>
              </Show>
            </Text>
          ),
          numbered: false,
        };
      });
    }
    return [];
  });

  return (
    <MasterDetailPane
      width={Math.max(20, props.width - 2)}
      rows={props.rows}
      minSplitWidth={88}
      masterRatio={0.48}
      masterMin={42}
      arrowFocus={false}
      focus={props.focus}
      actions={props.inspectorActions}
      master={masterWidth => (
        <OptionList
          width={masterWidth}
          cursor={props.cursor}
          onCursorChange={props.onCursorChange}
          isActive={!props.busy && !props.focus.detailFocused()}
          items={selectableItems()}
        />
      )}
      detail={detailWidth => {
        const mode = SANDBOX_MODES[props.cursor];
        const cardWidth = Math.max(16, detailWidth - 2);
        const spacious = props.rows >= 30;
        const sectionGap = spacious ? 1 : 0;
        const summary = sandboxOptionSummary(props.tab, props.cursor);
        return (
          <Box flexDirection="column" width={detailWidth} minWidth={0}>
            <Text bold color={color('accent')} wrap="truncate-end">
              {props.tab === 0
                ? (mode?.label ?? 'Sandbox Mode')
                : props.cursor === 0
                  ? 'Unsandboxed fallback'
                  : 'Strict sandbox mode'}
            </Text>
            <StudioSection title="Protection matrix" width={detailWidth} divider marginTop={sectionGap}>
              <StudioMetaGrid width={detailWidth} rows={props.protectionMatrixRows} />
            </StudioSection>
            <StudioSection title="How it works" width={detailWidth} marginTop={sectionGap}>
              <For each={wrapText(summary, cardWidth)}>{line => <TextLine>{line}</TextLine>}</For>
              <Show when={spacious}>
                <For
                  each={wrapText(
                    'Protected always: .git, .cosmew, ~/.ssh, ~/.aws, keychain, and private network hosts.',
                    cardWidth,
                  )}
                >
                  {line => <TextLine color={color('foregroundMuted')}>{line}</TextLine>}
                </For>
              </Show>
            </StudioSection>
            <Show when={props.tab === 0 && !props.sandbox.enabled}>
              <Box marginTop={sectionGap} flexDirection="column" minWidth={0}>
                <StudioProblemCard
                  title="Sandbox is disabled"
                  explanation={
                    spacious
                      ? 'Shell commands run without OS filesystem or network isolation until you enable a sandbox mode.'
                      : 'Runs without OS isolation until enabled.'
                  }
                  quickFixLabel="select sandboxed mode"
                  onQuickFix={() => {
                    if (!props.busy) props.onCursorChange(0);
                  }}
                  isActive={!props.busy}
                  width={cardWidth}
                />
              </Box>
            </Show>
            <InspectorActions
              actions={props.inspectorActions}
              focused={props.focus.detailFocused()}
              cursor={props.focus.actionCursor()}
              onInvoke={idx => props.focus.invokeAction(idx)}
              arrowHint={false}
            />
          </Box>
        );
      }}
    />
  );
}
