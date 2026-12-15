/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {useTranslateText} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import type {HeroColumnsSectionProps} from '../types';
import {HeroRecentSessionRow, HeroWorkspaceFields} from './fields';
import {HERO_EXPLORE_COMMANDS, HERO_QUICK_START} from './helpers';
import {fitCellWidth} from './logic';

export function HeroColumnsSection(props: HeroColumnsSectionProps) {
  const tr = useTranslateText();
  const ui = useUiTheme();

  return (
    <Show
      when={props.full}
      fallback={
        <>
          <HeroWorkspaceFields
            width={props.innerWidth}
            full={props.full}
            model={props.model}
            reasoningEffort={props.reasoningEffort}
            fastMode={props.fastMode}
            connected={props.connected}
            accountAlias={props.accountAlias}
            permissions={props.permissions}
            viewLabel={props.viewLabel}
            skillCount={props.skillCount}
            mcpConnected={props.mcpConnected}
            mcpTotal={props.mcpTotal}
            workspace={props.workspace}
            onCommand={props.onCommand}
            onCycleMode={props.onCycleMode}
            triggerAction={props.triggerAction}
          />
          <Box height={1} width={props.innerWidth} flexDirection="row" overflow="hidden" flexShrink={0}>
            <For each={HERO_QUICK_START}>
              {([key], index) => (
                <>
                  <Show when={index() > 0}>
                    <Text flexShrink={0} color={ui.color('dim')}>
                      {' · '}
                    </Text>
                  </Show>
                  <Text
                    flexShrink={0}
                    color={ui.color('command')}
                    onMouseDown={event => props.triggerQuickStart(event, key)}
                  >
                    {key}
                  </Text>
                </>
              )}
            </For>
          </Box>
        </>
      }
    >
      <Box height={1 + HERO_QUICK_START.length} flexShrink={0}>
        <Box width={props.leftWidth} flexDirection="column" flexShrink={0}>
          <Text height={1} bold color={ui.color('accent')}>
            {tr('WORKSPACE', 'THƯ MỤC LÀM VIỆC')}
          </Text>
          <HeroWorkspaceFields
            width={props.leftWidth}
            full={props.full}
            model={props.model}
            reasoningEffort={props.reasoningEffort}
            fastMode={props.fastMode}
            connected={props.connected}
            accountAlias={props.accountAlias}
            permissions={props.permissions}
            viewLabel={props.viewLabel}
            skillCount={props.skillCount}
            mcpConnected={props.mcpConnected}
            mcpTotal={props.mcpTotal}
            workspace={props.workspace}
            onCommand={props.onCommand}
            onCycleMode={props.onCycleMode}
            triggerAction={props.triggerAction}
          />
        </Box>
        <Box width={3} flexDirection="column" flexShrink={0}>
          <For each={Array.from({length: 1 + HERO_QUICK_START.length})}>
            {() => (
              <Text height={1} color={ui.color('rule')}>
                {' │ '}
              </Text>
            )}
          </For>
        </Box>
        <Box width={props.rightWidth} flexDirection="column" flexShrink={0}>
          <Text height={1} bold color={ui.color('accent')}>
            {tr('QUICK START', 'BẮT ĐẦU NHANH')}
          </Text>
          <For each={HERO_QUICK_START}>
            {([key, en, vi]) => (
              <Box
                width={props.rightWidth}
                height={1}
                flexShrink={0}
                onMouseDown={event => props.triggerQuickStart(event, key)}
              >
                <Text width={10} color={ui.color('command')}>
                  {key}
                </Text>
                <Text width={props.rightWidth - 10} color={ui.color('dim')}>
                  {fitCellWidth(tr(en, vi), props.rightWidth - 10)}
                </Text>
              </Box>
            )}
          </For>
        </Box>
        <Show when={props.threeCol}>
          <Box width={3} flexDirection="column" flexShrink={0}>
            <For each={Array.from({length: 1 + HERO_QUICK_START.length})}>
              {() => (
                <Text height={1} color={ui.color('rule')}>
                  {' │ '}
                </Text>
              )}
            </For>
          </Box>
          <Box width={props.thirdWidth} flexDirection="column" flexShrink={0}>
            <Show
              when={props.sideRecent.length > 0}
              fallback={
                <>
                  <Text height={1} bold color={ui.color('accent')}>
                    {tr('MORE COMMANDS', 'LỆNH KHÁC')}
                  </Text>
                  <For each={HERO_EXPLORE_COMMANDS}>
                    {([key, en, vi]) => (
                      <Box
                        width={props.thirdWidth}
                        height={1}
                        flexShrink={0}
                        onMouseDown={event => props.triggerAction(event, key, props.onCommand)}
                      >
                        <Text width={10} color={ui.color('command')}>
                          {key}
                        </Text>
                        <Text width={Math.max(1, props.thirdWidth - 10)} color={ui.color('dim')}>
                          {fitCellWidth(tr(en, vi), Math.max(1, props.thirdWidth - 10))}
                        </Text>
                      </Box>
                    )}
                  </For>
                </>
              }
            >
              <Box height={1} width={props.thirdWidth} justifyContent="space-between" flexShrink={0}>
                <Text bold color={ui.color('accent')}>
                  {tr('RECENT SESSIONS', 'PHIÊN GẦN ĐÂY')}
                </Text>
                <Text
                  color={ui.color('command')}
                  onMouseDown={event => props.triggerAction(event, '/resume', props.onCommand)}
                >
                  /resume
                </Text>
              </Box>
              <For each={props.sideRecent}>
                {session => (
                  <HeroRecentSessionRow
                    session={session}
                    containerWidth={props.thirdWidth}
                    explicitBoxWidth
                    detailMaxWidth={20}
                    onResumeSession={props.onResumeSession}
                    triggerAction={props.triggerAction}
                  />
                )}
              </For>
            </Show>
          </Box>
        </Show>
      </Box>
    </Show>
  );
}
