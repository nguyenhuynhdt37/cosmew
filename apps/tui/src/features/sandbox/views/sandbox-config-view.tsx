/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box} from '../../../ui/primitives/primitives';
import {StudioMetaGrid, StudioSection, type StudioMetaRow} from '../../../ui/layout/studio-chrome';
import {TextLine, wrapText} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import type {SandboxConfigRow, SandboxSnapshot} from '../types';

export interface SandboxConfigViewProps {
  sandbox: SandboxSnapshot;
  wideDashboard: boolean;
  leftColWidth: number;
  rightColWidth: number;
  rightContentWidth: number;
  configRows: readonly SandboxConfigRow[];
  sandboxSummaryRows: readonly StudioMetaRow[];
}

export function SandboxConfigView(props: SandboxConfigViewProps) {
  const {color} = useTheme();
  const ui = useUiTheme();

  return (
    <Show
      when={props.wideDashboard}
      fallback={
        <Box flexDirection="column" minWidth={0}>
          <For each={props.configRows}>
            {row => (
              <TextLine
                color={
                  row.heading
                    ? color('markdownHeading')
                    : row.muted
                      ? color('foregroundMuted')
                      : color('syntaxFunction')
                }
              >
                {row.text}
              </TextLine>
            )}
          </For>
        </Box>
      }
    >
      <Box flexDirection="row" columnGap={3} width="100%" minWidth={0}>
        <Box flexDirection="column" width={props.leftColWidth} minWidth={0} flexShrink={0}>
          <StudioSection title="Excluded commands" width={props.leftColWidth} divider tone="info">
            <Show
              when={props.sandbox.excludedCommands.length > 0}
              fallback={<TextLine color={color('foregroundMuted')}>{'  (none configured)'}</TextLine>}
            >
              <For each={props.sandbox.excludedCommands}>
                {value => <TextLine color={color('syntaxFunction')}>{`  • ${value}`}</TextLine>}
              </For>
            </Show>
          </StudioSection>
          <StudioSection title="Current sandbox status" width={props.leftColWidth} divider marginTop={1}>
            <TextLine color={props.sandbox.enabled ? color('success') : color('foregroundMuted')}>
              {`  • Sandbox: ${props.sandbox.enabled ? 'Enabled' : 'Disabled'}`}
            </TextLine>
            <TextLine color={color('foregroundMuted')}>
              {`  • Auto-allow: ${props.sandbox.autoAllowBashIfSandboxed ? 'Enabled' : 'Disabled'}`}
            </TextLine>
            <TextLine color={color('foregroundMuted')}>
              {`  • Allow unsandboxed fallback: ${props.sandbox.allowUnsandboxedCommands ? 'Enabled' : 'Disabled'}`}
            </TextLine>
          </StudioSection>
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
          <StudioSection title="Allowed network domains" width={props.rightContentWidth} divider tone="info">
            <Show
              when={props.sandbox.allowedDomains.length > 0}
              fallback={<TextLine color={color('foregroundMuted')}>{'  (none configured)'}</TextLine>}
            >
              <For each={props.sandbox.allowedDomains}>
                {value => <TextLine color={color('syntaxFunction')}>{`  • ${value}`}</TextLine>}
              </For>
            </Show>
          </StudioSection>
          <StudioSection title="Policy summary" width={props.rightContentWidth} divider marginTop={1}>
            <StudioMetaGrid width={props.rightContentWidth} rows={props.sandboxSummaryRows} />
          </StudioSection>
          <StudioSection title="Network policy" width={props.rightContentWidth} marginTop={1}>
            <For
              each={wrapText(
                'Allowed domains route through the Cosmew loopback proxy; localhost direct; private IPs blocked.',
                props.rightContentWidth,
              )}
            >
              {line => <TextLine color={color('foregroundMuted')}>{line}</TextLine>}
            </For>
          </StudioSection>
        </Box>
      </Box>
    </Show>
  );
}
