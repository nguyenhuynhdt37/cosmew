/** @jsxImportSource @opentui/solid */
import {Match, Switch} from 'solid-js';
import type {SkillVisibility} from '@cosmew/contracts';
import {AgentsDialog} from '../../agents/main';
import {HooksDialog} from '../../hooks-manager/dialog/main';
import {McpDialog} from '../../mcp-manager/mcp-dialog';
import {PluginsDialog} from '../../plugins/main';
import {SkillsDialog} from '../../skills/main';
import type {ExtensionTab} from '../types';

export interface ExtensionsTabPaneProps {
  tab: ExtensionTab;
  width: number;
  visibleRows: number;
  mcpInitialAdd: boolean;
  skillsFlushError: string;
  onClose?: () => void;
  onSkillChange?: (changes: Record<string, SkillVisibility>) => void;
  onFlushSkills?: () => Promise<boolean>;
  onOpenPermissions?: () => void;
  onSubflowChange: (locked: boolean) => void;
  onFullscreenChange: (fullscreen: boolean) => void;
  onSelectTab: (next: ExtensionTab) => void;
  onClearSkillsSaveError: () => void;
  onRetrySkillsSuccess: () => void;
}

export function ExtensionsTabPane(props: ExtensionsTabPaneProps) {
  return (
    <Switch>
      <Match when={props.tab === 'MCP'}>
        <McpDialog
          embedded
          width={props.width}
          visibleRows={props.visibleRows}
          initialAdd={props.mcpInitialAdd}
          onSubflowChange={props.onSubflowChange}
          onFullscreenChange={props.onFullscreenChange}
        />
      </Match>
      <Match when={props.tab === 'Plugins'}>
        <PluginsDialog
          embedded
          width={props.width}
          visibleRows={props.visibleRows}
          onSubflowChange={props.onSubflowChange}
          onFullscreenChange={props.onFullscreenChange}
          onOpenMcp={() => props.onSelectTab('MCP')}
        />
      </Match>
      <Match when={props.tab === 'Hooks'}>
        <HooksDialog
          embedded
          width={props.width}
          visibleRows={props.visibleRows}
          onSubflowChange={props.onSubflowChange}
          onFullscreenChange={props.onFullscreenChange}
          onOpenPermissions={props.onOpenPermissions}
          onOpenPlugins={() => props.onSelectTab('Plugins')}
        />
      </Match>
      <Match when={props.tab === 'Skills'}>
        <SkillsDialog
          embedded
          width={props.width}
          visibleRows={props.visibleRows}
          onChange={changes => props.onSkillChange?.(changes)}
          onFlush={props.onFlushSkills}
          onClose={props.onClose}
          saveError={props.skillsFlushError}
          onClearSaveError={props.onClearSkillsSaveError}
          onRetrySuccess={props.onRetrySkillsSuccess}
          onSubflowChange={props.onSubflowChange}
        />
      </Match>
      <Match when={props.tab === 'Agents'}>
        <AgentsDialog
          embedded
          width={props.width}
          visibleRows={props.visibleRows}
          onClose={props.onClose}
          onSubflowChange={props.onSubflowChange}
          onFullscreenChange={props.onFullscreenChange}
        />
      </Match>
    </Switch>
  );
}
