/** @jsxImportSource @opentui/solid */
import {createEffect, createSignal, onCleanup, type Accessor} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {useClientEvents, useClientState} from '../../contexts/client';
import {useOverlay} from '../../contexts/overlay';
import {PermissionRequestDialog, PermissionRulesDialog} from '../permissions';
import {QuestionRequestDialog} from '../question';
import {PlanApprovalDialog} from '../plan-approval';
import {ModelsDialog, EffortDialog} from '../models';
import {ConnectDialog} from '../connect';
import {SettingsDialog} from '../settings';
import {SandboxDialog} from '../sandbox';
import {ThemesDialog} from '../themes';
import {HelpDialog} from '../help';

/** Composition adapter only: every mutation remains on the SDK client. */
export function useFeatureDialogs(options: {
  width: Accessor<number>;
  ready: Accessor<boolean>;
  busy: Accessor<boolean>;
  notice(text: string): void;
  command(text: string): void;
  changed(): void;
  cancelTurn(): void;
  edit?: (text: string) => Promise<string | undefined>;
  editorLabel?: string;
}) {
  const state = useClientState();
  const client = state.client;
  const overlay = useOverlay();
  const [interaction, refresh] = createSignal(0);
  useClientEvents({interaction: () => refresh(value => value + 1), plan: () => refresh(value => value + 1)});
  const open = (route: string, args?: string): boolean => {
    const accountId = args
      ? (client
          .listAccounts()
          .find(account => account.id === args || account.alias.toLowerCase() === args.toLowerCase())?.id ?? args)
      : undefined;
    const show = (id: string, content: () => JSX.Element) => {
      overlay.open(id, content);
      return true;
    };
    switch (route) {
      case 'connect':
      case 'accounts':
      case 'switch':
      case 'logout':
        return show('connect', () => (
          <ConnectDialog
            width={options.width()}
            initialStep={route === 'connect' ? 'provider' : 'accounts'}
            action={route === 'logout' ? 'logout' : route === 'switch' ? 'switch' : undefined}
            accountId={accountId}
            onChanged={options.changed}
            isStreaming={options.busy()}
          />
        ));
      case 'models':
        return show(route, () => (
          <ModelsDialog width={options.width()} onChanged={options.changed} isStreaming={options.busy()} />
        ));
      case 'effort':
        return show(route, () => <EffortDialog width={options.width()} />);
      case 'themes':
        return show('theme', () => <ThemesDialog width={options.width()} />);
      case 'help':
        return show(route, () => <HelpDialog width={options.width()} onCommand={options.command} />);
      case 'permissions':
        return show(route, () => <PermissionRulesDialog width={options.width()} />);
      case 'sandbox':
        return show(route, () => <SandboxDialog width={options.width()} />);
      case 'settings':
      case 'status':
      case 'usage':
      case 'stats':
        return show(route, () => (
          <SettingsDialog
            width={options.width()}
            initialTab={
              route === 'settings' ? 'Config' : route === 'status' ? 'Status' : route === 'stats' ? 'Stats' : 'Usage'
            }
            isStreaming={options.busy()}
            onNavigate={action => {
              if (action === 'editor-mode') client.setEditorMode(client.editorMode() === 'vim' ? 'normal' : 'vim');
              else if (!open(action)) options.notice(`The Solid shell does not yet support /${action}.`);
            }}
          />
        ));
      default:
        return false;
    }
  };
  const modal = (id: string | undefined) => !!id && /^(permission|question|plan):/.test(id);
  const reconcile = () => {
    if (!options.ready()) return;
    const active = overlay.active;
    const waiting = client.listPendingPermissions();
    const permission = waiting.find(request => active?.id === `permission:${request.approvalId}`) ?? waiting.at(-1);
    const question = client.listPendingQuestions()[0];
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
          onDenied={reason => {
            if (!reason.trim()) return;
            const result = client.submitWhileBusy(`Permission denied. User feedback: ${reason}`);
            options.notice(
              result.disposition === 'rejected'
                ? 'Denial feedback was not accepted; resend after the turn.'
                : 'Denial feedback accepted.',
            );
          }}
        />
      ));
    else if (question)
      present(`question:${question.questionId}`, () => (
        <QuestionRequestDialog width={options.width()} request={question} />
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
  return {open};
}
