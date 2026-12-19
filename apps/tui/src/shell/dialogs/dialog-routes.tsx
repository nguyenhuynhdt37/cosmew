/** @jsxImportSource @opentui/solid */
import type {Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {useClientState} from '../../contexts/client';
import {useOverlay} from '../../contexts/overlay';
import {sessionOnlyLanguageNotice} from '../../contexts/ui-language';
import {PermissionRulesDialog} from '../../features/permissions/main';
import {EffortDialog, ImageModelDialog, ModelsDialog} from '../../features/models/main';
import {DiffDialog} from '../../features/diff/main';
import {ConnectDialog} from '../../features/connect/main';
import {SettingsDialog} from '../../features/settings/main';
import {SandboxDialog} from '../../features/sandbox/main';
import {ThemesDialog} from '../../features/themes/main';
import {LanguageDialog} from '../../features/language/main';
import {HelpDialog} from '../../features/help/main';
import {SessionsDialog} from '../../features/sessions/main';
import {BackgroundTasksDialog} from '../../features/background-tasks/main';
import {AgentsDialog} from '../../features/agents/main';
import {ExtensionsDialog, type ExtensionTab} from '../../features/extensions/main';
import {SkillsDialog} from '../../features/skills/main';
import {MemoryDialog} from '../../features/memory/main';
import {HooksDialog} from '../../features/hooks-manager/dialog/main';
import type {HooksStudioTab} from '../../features/hooks-manager/types';
import {McpDialog} from '../../features/mcp-manager/mcp-dialog';
import type {McpStudioTab} from '../../features/mcp-manager/logic/studio-tabs';
import {PluginsDialog} from '../../features/plugins/main';
import type {PluginStudioTab} from '../../features/plugins/types';
import {RewindDialog} from '../../features/rewind/main';
import {UndoDialog} from '../../features/undo/main';
import {Usage, useUsage} from '../../features/usage/main';
import {VoiceDialog} from '../../features/voice/main';
import {WebSearchDialog} from '../../features/web-search/main';
import type {SettingsSection} from '../../features/settings/logic';

const INLINE_ROUTES = new Set(['effort', 'context', 'undo', 'themes', 'theme', 'language']);

const TAB_ALIASES = {
  extensions: {
    plugins: 'Plugins',
    plugin: 'Plugins',
    hooks: 'Hooks',
    hook: 'Hooks',
    skills: 'Skills',
    skill: 'Skills',
    agents: 'Agents',
    agent: 'Agents',
  } as Readonly<Record<string, ExtensionTab>>,
  mcp: {
    add: 'Add',
    browse: 'Browse',
    import: 'Import',
  } as Readonly<Record<string, McpStudioTab>>,
  plugins: {
    browse: 'Browse',
    search: 'Browse',
    install: 'Install',
    add: 'Install',
    import: 'Import',
    marketplaces: 'Marketplaces',
    marketplace: 'Marketplaces',
  } as Readonly<Record<string, PluginStudioTab>>,
  hooks: {
    templates: 'Templates',
    browse: 'Templates',
    search: 'Templates',
    add: 'Add',
    import: 'Import',
    events: 'Events',
  } as Readonly<Record<string, HooksStudioTab>>,
  settings: {
    settings: 'Config',
    status: 'Status',
    stats: 'Stats',
    cost: 'Stats',
    usage: 'Usage',
  } as Readonly<Record<string, 'Config' | 'Status' | 'Stats' | 'Usage'>>,
} as const;

function lookupAlias<T extends string>(table: Readonly<Record<string, T>>, key: string | undefined, fallback: T): T {
  if (!key) return fallback;
  return Object.hasOwn(table, key) ? table[key]! : fallback;
}

function ContextDialog(props: {width: number}) {
  const overlay = useOverlay();
  const state = useUsage({kind: 'context', onClose: overlay.close});
  return <Usage state={state} width={props.width} />;
}

export interface FeatureDialogsOptions {
  width: Accessor<number>;
  ready: Accessor<boolean>;
  detachOnExit?: boolean;
  busy: Accessor<boolean>;
  notice(text: string): void;
  command(text: string): void;
  changed(): void;
  restoreDraft(text: string): void;
  cancelTurn(): void;
  closePanel?(): void;
  edit?: (text: string) => Promise<string | undefined>;
  editorLabel?: string;
  opened?(id: string, route: string): void;
}

type ShellClient = ReturnType<typeof useClientState>['client'];
type SkillOverrides = Parameters<ShellClient['saveSkillOverrides']>[0];

export function createFeatureDialogOpener(deps: {
  client: ShellClient;
  overlay: ReturnType<typeof useOverlay>;
  options: FeatureDialogsOptions;
  section: Accessor<SettingsSection>;
  setSection: (next: SettingsSection) => void;
  resetSkillOverrides: () => void;
  setSkillOverrides: (changes: SkillOverrides) => void;
  flushSkillOverrides: () => Promise<boolean>;
}) {
  const {client, overlay, options, section, setSection, resetSkillOverrides, setSkillOverrides, flushSkillOverrides} =
    deps;

  const open = (route: string, args?: string): boolean => {
    const accountId = args
      ? (client
          .listAccounts()
          .find(account => account.id === args || account.alias.toLowerCase() === args.toLowerCase())?.id ?? args)
      : undefined;
    const show = (id: string, content: () => JSX.Element) => {
      options.opened?.(id, route);
      overlay.open(id, content, INLINE_ROUTES.has(route) ? undefined : {fullScreen: true});
      return true;
    };
    switch (route) {
      case 'connect':
      case 'accounts':
      case 'logout':
        return show('connect', () => (
          <ConnectDialog
            width={options.width()}
            initialStep={route === 'connect' ? 'provider' : 'accounts'}
            initialProviderId={
              route === 'connect' && args
                ? client.listIntegrations().find(i => (i.providerIds ?? [i.provider.id]).includes(args))?.provider.id
                : undefined
            }
            action={route === 'logout' ? 'logout' : undefined}
            accountId={route === 'connect' ? undefined : accountId}
            onChanged={options.changed}
            onOpenModels={id => open('models', id)}
            isStreaming={options.busy()}
          />
        ));
      case 'models':
        return show('models', () => (
          <ModelsDialog
            width={options.width()}
            accountId={args ? accountId : undefined}
            onChanged={options.changed}
            isStreaming={options.busy()}
          />
        ));
      case 'image-models':
      case 'image-model':
        return show('image-models', () => (
          <ImageModelDialog width={options.width()} initialQuery={args} onChanged={options.changed} />
        ));
      case 'web-search':
      case 'search':
        return show('web-search', () => (
          <WebSearchDialog width={options.width()} initialQuery={args} onChanged={options.changed} />
        ));
      case 'voice':
      case 'voice-model':
      case 'dictate':
        return show('voice', () => (
          <VoiceDialog width={options.width()} initialQuery={args} onChanged={options.changed} />
        ));
      case 'effort':
        return show(route, () => <EffortDialog width={options.width()} />);
      case 'themes':
      case 'theme':
        return show('theme', () => <ThemesDialog width={options.width()} />);
      case 'language':
        return show(route, () => (
          <LanguageDialog
            width={options.width()}
            onClose={overlay.close}
            onSelect={language => {
              overlay.close();
              if (client.appearanceNotices().length) options.notice(sessionOnlyLanguageNotice(language));
            }}
          />
        ));
      case 'help':
        return show(route, () => (
          <HelpDialog
            width={options.width()}
            onCommand={options.command}
            onSelectDraft={draft => options.restoreDraft(draft)}
          />
        ));
      case 'permissions':
        return show(route, () => <PermissionRulesDialog width={options.width()} />);
      case 'sandbox':
        return show(route, () => <SandboxDialog width={options.width()} />);
      case 'sessions':
        return show(route, () => (
          <SessionsDialog width={options.width()} onChanged={options.changed} onNotice={options.notice} />
        ));
      case 'background-tasks':
        return show(route, () => <BackgroundTasksDialog width={options.width()} initialTaskId={args} />);
      case 'extensions': {
        const initialTab = lookupAlias(TAB_ALIASES.extensions, args?.trim().toLowerCase(), 'MCP');
        resetSkillOverrides();
        return show(route, () => (
          <ExtensionsDialog
            width={options.width()}
            initialTab={initialTab}
            onSkillChange={setSkillOverrides}
            onFlushSkills={flushSkillOverrides}
            onOpenPermissions={() => {
              void open('permissions');
            }}
            onClose={options.closePanel}
          />
        ));
      }
      case 'mcp': {
        const sub = args?.trim().toLowerCase();
        const initialTab = lookupAlias(TAB_ALIASES.mcp, sub, 'Installed');
        return show(route, () => (
          <McpDialog
            width={options.width()}
            initialTab={initialTab}
            initialAdd={sub === 'add'}
            onClose={options.closePanel}
          />
        ));
      }
      case 'plugins': {
        const [first = '', ...rest] = (args?.trim() ?? '').split(/\s+/);
        const sub = first.toLowerCase();
        const initialTab = lookupAlias(TAB_ALIASES.plugins, sub, 'Installed');
        const initialBrowseQuery =
          (sub === 'browse' || sub === 'search') && rest.length > 0 ? rest.join(' ') : undefined;
        return show(route, () => (
          <PluginsDialog
            width={options.width()}
            initialTab={initialTab}
            initialBrowseQuery={initialBrowseQuery}
            onClose={options.closePanel}
            onOpenMcp={() => {
              void open('mcp');
            }}
          />
        ));
      }
      case 'hooks': {
        const initialTab = lookupAlias(TAB_ALIASES.hooks, args?.trim().toLowerCase(), 'Configured');
        return show(route, () => (
          <HooksDialog
            width={options.width()}
            initialTab={initialTab}
            onClose={options.closePanel}
            onOpenPermissions={() => {
              void open('permissions');
            }}
            onOpenPlugins={() => {
              void open('plugins');
            }}
          />
        ));
      }
      case 'skills':
        resetSkillOverrides();
        return show(route, () => (
          <SkillsDialog
            width={options.width()}
            onChange={setSkillOverrides}
            onFlush={flushSkillOverrides}
            onClose={options.closePanel}
          />
        ));
      case 'agents':
        return show(route, () => <AgentsDialog width={options.width()} onClose={options.closePanel} />);
      case 'memory':
        return show(route, () => <MemoryDialog width={options.width()} />);
      case 'diff':
        return show('diff', () => (
          <DiffDialog width={options.width()} onClose={options.closePanel} onNotice={options.notice} />
        ));
      case 'context':
        return show(route, () => <ContextDialog width={options.width()} />);
      case 'undo':
        return show(route, () => (
          <UndoDialog
            width={options.width()}
            onCancel={() => (options.closePanel ? options.closePanel() : overlay.close())}
            onUndone={(draft, notice) => {
              overlay.close();
              options.changed();
              options.restoreDraft(draft);
              if (notice) options.notice(notice);
            }}
          />
        ));
      case 'rewind':
        return show(route, () => (
          <RewindDialog
            width={options.width()}
            onCancel={() => (options.closePanel ? options.closePanel() : overlay.close())}
          />
        ));
      case 'cost':
      case 'settings':
      case 'status':
      case 'usage':
      case 'stats': {
        const initialTab = lookupAlias(TAB_ALIASES.settings, route, 'Usage');
        return show(route, () => (
          <SettingsDialog
            width={options.width()}
            initialTab={initialTab}
            initialSection={section()}
            onSectionChange={setSection}
            isStreaming={options.busy()}
            onNavigate={action => {
              if (!open(action)) options.notice(`Not implemented: ${action}`);
            }}
          />
        ));
      }
      default:
        return false;
    }
  };

  return open;
}
