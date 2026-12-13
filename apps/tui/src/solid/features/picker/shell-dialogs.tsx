/** @jsxImportSource @opentui/solid */
import {callClient} from '../../hooks/client-call';
import {createEffect, createSignal, onCleanup, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import type {PermissionPromptRequest} from '@cosmew/contracts';
import {useClientEvents, useClientState} from '../../contexts/client';
import {useOverlay} from '../../contexts/overlay';
import {sessionOnlyLanguageNotice} from '../../contexts/ui-language';
import {PermissionRequestDialog, PermissionRulesDialog} from '../permissions';
import {QuestionRequestDialog} from '../question';
import {PlanApprovalDialog} from '../plan-approval';
import {ModelsDialog, EffortDialog} from '../models';
import {DiffDialog} from '../diff';
import {ConnectDialog} from '../connect';
import {SettingsDialog} from '../settings';
import {SandboxDialog} from '../sandbox';
import {ThemesDialog} from '../themes';
import {LanguageDialog} from '../language';
import {HelpDialog} from '../help';
import {SessionsDialog} from '../sessions';
import {BackgroundTasksDialog} from '../background-tasks';
import {AgentsDialog} from '../agents';
import {ExtensionsDialog, type ExtensionTab} from '../extensions';
import {SkillsDialog} from '../skills';
import {MemoryDialog} from '../memory';
import {HooksDialog, McpDialog, PluginsDialog, RewindDialog} from '../panels';
import {UndoDialog} from '../undo';
import {Usage, useUsage} from '../usage';
import type {SettingsSection} from '../../../core/features/settings/logic';

const INLINE_ROUTES = new Set(['effort', 'context', 'undo', 'themes', 'theme', 'language']);

function ContextDialog(props: {width: number}) {
  const overlay = useOverlay();
  const state = useUsage({kind: 'context', onClose: overlay.close});
  return <Usage state={state} width={props.width} />;
}

/** Composition adapter only: every mutation remains on the SDK client. */
export function useFeatureDialogs(options: {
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
}) {
  const state = useClientState();
  const client = state.client;
  const overlay = useOverlay();
  const [interaction, refresh] = createSignal(0);
  useClientEvents({interaction: () => refresh(value => value + 1), plan: () => refresh(value => value + 1)});
  const [section, setSection] = createSignal<SettingsSection>('General');
  let skillOverrides: Parameters<typeof client.saveSkillOverrides>[0] = {};
  const flushSkillOverrides = async (): Promise<boolean> => {
    if (!Object.keys(skillOverrides).length) return true;
    try {
      await callClient(client, 'saveSkillOverrides', skillOverrides);
      skillOverrides = {};
      return true;
    } catch {
      options.notice('Could not save skill visibility.');
      return false;
    }
  };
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
            accountId={route === 'models' && args ? accountId : undefined}
            onChanged={options.changed}
            isStreaming={options.busy()}
          />
        ));
      case 'effort':
        return show(route, () => <EffortDialog width={options.width()} />);
      case 'themes':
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
        const sub = args?.trim().toLowerCase();
        const initialTab: ExtensionTab =
          sub === 'plugins' || sub === 'plugin'
            ? 'Plugins'
            : sub === 'hooks' || sub === 'hook'
              ? 'Hooks'
              : sub === 'skills' || sub === 'skill'
                ? 'Skills'
                : sub === 'agents' || sub === 'agent'
                  ? 'Agents'
                  : 'MCP';
        skillOverrides = {};
        return show(route, () => (
          <ExtensionsDialog
            width={options.width()}
            initialTab={initialTab}
            onSkillChange={changes => {
              skillOverrides = changes;
            }}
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
        const initialTab =
          sub === 'add' ? 'Add' : sub === 'browse' ? 'Browse' : sub === 'import' ? 'Import' : 'Installed';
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
        const trimmed = args?.trim() ?? '';
        const [first = '', ...rest] = trimmed.split(/\s+/);
        const sub = first.toLowerCase();
        const initialTab =
          sub === 'browse' || sub === 'search'
            ? 'Browse'
            : sub === 'install' || sub === 'add'
              ? 'Install'
              : sub === 'import'
                ? 'Import'
                : sub === 'marketplaces' || sub === 'marketplace'
                  ? 'Marketplaces'
                  : 'Installed';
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
        const sub = args?.trim().toLowerCase();
        const initialTab =
          sub === 'templates' || sub === 'browse' || sub === 'search'
            ? 'Templates'
            : sub === 'add'
              ? 'Add'
              : sub === 'import'
                ? 'Import'
                : sub === 'events'
                  ? 'Events'
                  : 'Configured';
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
        skillOverrides = {};
        return show(route, () => (
          <SkillsDialog
            width={options.width()}
            onChange={changes => {
              skillOverrides = changes;
            }}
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
      case 'stats':
        return show(route, () => (
          <SettingsDialog
            width={options.width()}
            initialTab={
              route === 'settings'
                ? 'Config'
                : route === 'status'
                  ? 'Status'
                  : route === 'stats' || route === 'cost'
                    ? 'Stats'
                    : 'Usage'
            }
            initialSection={section()}
            onSectionChange={setSection}
            isStreaming={options.busy()}
            onNavigate={action => {
              if (!open(action)) options.notice(`Not implemented: ${action}`);
            }}
          />
        ));
      default:
        return false;
    }
  };
  const modal = (id: string | undefined) => !!id && /^(permission|question|plan):/.test(id);
  let pinnedApprovalId: string | undefined;
  const nextWaitingPermission = (waiting: readonly PermissionPromptRequest[]) => {
    // Pick the oldest pending prompt (FIFO): SDK sorts newest-first when timestamps differ,
    // and keeps insertion order (`waiting[0]` oldest) when timestamps match within the same ms.
    let oldest = waiting[0];
    if (!oldest) return undefined;
    let oldestAt = Date.parse(oldest.createdAt);
    for (let i = 1; i < waiting.length; i++) {
      const candidate = waiting[i]!;
      const candidateAt = Date.parse(candidate.createdAt);
      if (Number.isFinite(candidateAt) && (!Number.isFinite(oldestAt) || candidateAt < oldestAt)) {
        oldest = candidate;
        oldestAt = candidateAt;
      }
    }
    return oldest;
  };
  const reconcile = () => {
    if (!options.ready()) return;
    const active = overlay.active;
    const waiting = client.listPendingPermissions();
    const activePermission = waiting.find(request => active?.id === `permission:${request.approvalId}`);
    const pinnedPermission = pinnedApprovalId
      ? waiting.find(request => request.approvalId === pinnedApprovalId)
      : undefined;
    const permission = activePermission ?? pinnedPermission ?? nextWaitingPermission(waiting);
    pinnedApprovalId = permission?.approvalId;
    const pendingQuestions = client.listPendingQuestions();
    const question = pendingQuestions[0];
    const proposal = client.pendingPlanApproval();
    const present = (id: string, content: () => JSX.Element) => {
      if (active?.id === id) return;
      if (!active) overlay.open(id, content);
      else if (!modal(active.id)) overlay.push(id, content);
      else overlay.replace(id, content);
    };
    if (permission)
      present(`permission:${permission.approvalId}`, () => (
        <PermissionRequestDialog
          width={options.width()}
          request={permission}
          pendingCount={waiting.length}
          dismissOnUnmount={!options.detachOnExit}
          onDenied={async reason => {
            if (!reason.trim()) return;
            try {
              const result = await callClient(client, 'submitWhileBusy', `Permission denied. User feedback: ${reason}`);
              options.notice(
                result.disposition === 'rejected'
                  ? 'Denial feedback was not accepted; resend after the turn.'
                  : 'Denial feedback accepted.',
              );
            } catch {
              options.notice('Denial feedback could not be delivered.');
            }
          }}
        />
      ));
    else if (question)
      present(`question:${question.questionId}`, () => (
        <QuestionRequestDialog
          width={options.width()}
          request={question}
          pendingCount={pendingQuestions.length}
          dismissOnUnmount={!options.detachOnExit}
        />
      ));
    else if (proposal)
      present(`plan:${proposal.id}`, () => (
        <PlanApprovalDialog
          width={options.width()}
          onCancel={options.cancelTurn}
          onEdit={options.edit}
          editorLabel={options.editorLabel}
        />
      ));
    else if (modal(active?.id)) overlay.close();
  };
  // SDK events fire synchronously. Reconcile after the current answer handler has
  // closed its own view, so a second close cannot consume the restored panel.
  let scheduled = false;
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });
  createEffect(() => {
    interaction();
    state.revision();
    overlay.active;
    options.ready();
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (mounted) reconcile();
    });
  });
  const close = async () => {
    const id = overlay.active?.id;
    if ((id === 'skills' || id === 'extensions') && !(await flushSkillOverrides())) {
      return;
    }
    if (id?.startsWith('plan:')) options.cancelTurn();
    if (id?.startsWith('permission:')) {
      const closingId = id.slice('permission:'.length);
      if (pinnedApprovalId === closingId) pinnedApprovalId = undefined;
      if (options.detachOnExit) await callClient(client, 'dismissPermissionDialog', closingId).catch(() => {});
    }
    if (options.detachOnExit && id?.startsWith('question:'))
      await callClient(client, 'dismissQuestion', id.slice('question:'.length)).catch(() => {});
    if (overlay.active?.id !== id) return;
    overlay.close();
  };
  return {open, close};
}
