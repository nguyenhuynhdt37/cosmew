/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {LiveDialog} from '../../ui/dialog/dialog-layout';
import {Box} from '../../ui/primitives/primitives';
import type {ExtensionsDialogProps} from './types';
import {useExtensions} from './use-extensions';
import {ExtensionsHeader} from './views/extensions-header';
import {ExtensionsTabPane} from './views/extensions-tab-pane';

export {EXTENSION_TABS, type ExtensionTab, type ExtensionsDialogProps} from './types';

/** Trung tâm Extensions Hub dạng tab hợp nhất tích hợp MCP, Plugins, Hooks, Skills và Agents. */
export function ExtensionsDialog(props: ExtensionsDialogProps) {
  const vm = useExtensions(props);

  const renderActiveChild = () => (
    <ExtensionsTabPane
      tab={vm.tab()}
      width={vm.size.width}
      visibleRows={vm.innerRows()}
      mcpInitialAdd={vm.mcpInitialAdd()}
      skillsFlushError={vm.skillsFlushError()}
      onClose={props.onClose}
      onSkillChange={props.onSkillChange}
      onFlushSkills={props.onFlushSkills}
      onOpenPermissions={props.onOpenPermissions}
      onSubflowChange={vm.setSubflowLocked}
      onFullscreenChange={vm.setFullscreenChild}
      onSelectTab={next => void vm.selectTab(next)}
      onClearSkillsSaveError={vm.clearSkillsSaveError}
      onRetrySkillsSuccess={vm.retrySkillsSuccess}
    />
  );

  return (
    <Box
      flexDirection="column"
      width={vm.size.width}
      height={vm.fillViewport() ? vm.availableRows() : undefined}
      maxHeight={vm.availableRows()}
      minWidth={0}
      minHeight={0}
      overflow="hidden"
      backgroundColor={vm.bg()}
    >
      <Show when={!vm.fullscreenChild()}>
        <ExtensionsHeader
          title={vm.title()}
          width={vm.size.width}
          inset={vm.inset()}
          innerWidth={vm.innerWidth()}
          inlineTabs={vm.inlineTabs()}
          tabs={vm.hubTabs()}
          selected={vm.tab()}
          isActive={vm.headerActive()}
          backgroundColor={vm.bg()}
          borderColor={vm.borderColor()}
          onClose={() => void vm.closeHub()}
          onSelect={next => void vm.selectTab(next)}
          onHeightChange={vm.setHeaderHeight}
        />
      </Show>
      <Box
        flexDirection="column"
        width="100%"
        flexGrow={vm.fillViewport() ? 1 : 0}
        flexShrink={1}
        minWidth={0}
        minHeight={0}
        overflow="hidden"
        backgroundColor={vm.bg()}
      >
        <Show when={vm.childAvailableRows() !== undefined} fallback={renderActiveChild()}>
          <LiveDialog rows={vm.childAvailableRows()} fullScreen={vm.fullScreen()}>
            {renderActiveChild()}
          </LiveDialog>
        </Show>
      </Box>
    </Box>
  );
}
