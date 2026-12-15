/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box} from '../../../ui/primitives/primitives';
import {StudioTabs} from '../../../ui/layout/studio-chrome';
import {TextLine} from '../../../ui/primitives/text-line';
import {isPrimaryClick} from '../helpers';
import type {SettingsState} from '../hooks/use-settings';

export function SettingsSubject(props: {state: SettingsState}) {
  const theme = useTheme();
  const muted = () => theme.color('foregroundMuted');

  return (
    <>
      <StudioTabs
        tabs={props.state.studioTabs()}
        selected={props.state.tab()}
        onSelect={props.state.selectTab}
        width={Math.max(20, props.state.size.width - 2)}
        showHint={props.state.totalRows() >= 22 && !props.state.narrow()}
        hint={props.state.copy('Tab/Shift+Tab switch · Click any tab')}
      />
      <Show when={props.state.tab() === 'Config'}>
        <Box justifyContent="space-between" columnGap={2}>
          <TextLine bold color={theme.color('accent')} wrap="truncate-end">
            {props.state.copy(props.state.activeSection())}
          </TextLine>
          <Box
            flexShrink={1}
            minWidth={0}
            onMouseDown={event => {
              if (!isPrimaryClick(event)) return;
              event.stopPropagation();
              if (props.state.inputEnabled()) props.state.toggleScope();
            }}
          >
            <TextLine color={muted()} wrap="truncate-end">
              {props.state.vietnamese()
                ? `Phạm vi giao diện: ${props.state.scope() === 'project' ? 'dự án (chỉ phiên này)' : props.state.hasShadowedAppearance() ? 'toàn cục (phiên đang ghi đè)' : 'toàn cục'}`
                : props.state.narrow()
                  ? `Appearance scope: ${props.state.scope()}`
                  : `Appearance scope: ${props.state.scope() === 'project' ? 'project (session only)' : props.state.hasShadowedAppearance() ? 'global (session override active)' : props.state.scope()}`}
            </TextLine>
          </Box>
        </Box>
      </Show>
      <Show
        when={(props.state.tab() === 'Config' || props.state.tab() === 'Status') && props.state.untrusted().count > 0}
      >
        <Box
          minWidth={0}
          onMouseDown={event => {
            if (!isPrimaryClick(event)) return;
            event.stopPropagation();
            if (props.state.inputEnabled() && !props.state.task.busy()) props.state.onNavigate('permissions');
          }}
        >
          <TextLine wrap="truncate-end" color={theme.color('warning')}>
            {props.state.vietnamese()
              ? `⚠ Chưa tin cậy ${props.state.untrustedScopes()}. Nhấn Enter để xem trong /permissions`
              : `⚠ Untrusted ${props.state.untrusted().scopes.join(', ')} — press Enter to review in /permissions`}
          </TextLine>
        </Box>
      </Show>
    </>
  );
}
