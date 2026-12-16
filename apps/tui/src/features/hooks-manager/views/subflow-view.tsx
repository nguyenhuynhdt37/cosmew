/** @jsxImportSource @opentui/solid */
import {Match, Show, Switch} from 'solid-js';
import type {
  HookEventName,
  HookHandlerDefinition,
  HookImportCandidate,
  HookInput,
  HooksManagerSnapshot,
  HookSettingsScope,
  HookTemplate,
  HookTestResult,
  ManagedHookView,
} from '@cosmew/contracts';
import {useTranslateText} from '../../../contexts/ui-language';
import {OpenDialogConfirm} from '../../../ui/dialog/open-dialog-confirm';
import {safeText} from '../../../ui/primitives/text-line';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import {hookScopeLabel, hookTemplateCopy} from '../copy';
import {HookFormView} from '../form/main';
import {AddHookChoiceView, PasteJsonHookView} from '../form/review';
import type {HookFormSavePayload, HooksStackFrame, HookTestTarget} from '../types';
import {formatHookScope, isHookReadOnly} from '../configured-helpers';
import {HookActionsView} from './hook-actions-view';
import {ImportCandidatePicker} from './import-picker';
import {TemplateInstallPicker} from './templates-view';
import {HookTestView, HookValidateView} from './test-view';

export interface HooksSubflowViewProps {
  frame: HooksStackFrame;
  snapshot: HooksManagerSnapshot;
  width: number;
  embedded?: boolean;
  busy: boolean;
  notice?: OpenDialogStatusNotice;
  onPushFrame: (frame: HooksStackFrame) => void;
  onPopFrame: () => void;
  onValidateHook: (hook: ManagedHookView) => void;
  onToggleEnable: (hook: ManagedHookView, popAfter?: boolean) => void;
  onConfirmRemove: (hookId: string) => void;
  onRunTest: (
    target: HookTestTarget,
    opts: {live: boolean; sampleInput?: Partial<HookInput>},
  ) => Promise<HookTestResult | undefined>;
  onInstallTemplate: (template: HookTemplate, scope: HookSettingsScope) => void;
  onImportItems: (
    scope: HookSettingsScope,
    items: Array<{event: HookEventName; matcher?: string; definition: HookHandlerDefinition}>,
  ) => void;
  onParseSnippet: (text: string) => Promise<{candidates: HookImportCandidate[]; problems: string[]}>;
  onSaveHook: (payload: HookFormSavePayload) => void;
  onOpenPermissions: () => void;
  onOpenPlugins: () => void;
}

export function HooksSubflowView(props: HooksSubflowViewProps) {
  const t = useTranslateText();

  return (
    <Switch>
      <Match when={props.frame.kind === 'hook-actions' ? props.frame : false}>
        {frame => {
          const liveHook = () => props.snapshot.hooks.find(h => h.id === frame().hookId);
          return (
            <Show when={liveHook()}>
              {hook => (
                <HookActionsView
                  hook={hook()}
                  snapshot={props.snapshot}
                  width={props.width}
                  embedded={props.embedded}
                  busy={props.busy}
                  isActive={!props.busy}
                  notice={props.notice}
                  onDryRun={h =>
                    props.onPushFrame({kind: 'test', target: {kind: 'saved', hook: h}, initialMode: 'dry-run'})
                  }
                  onLiveTest={h =>
                    props.onPushFrame({kind: 'test', target: {kind: 'saved', hook: h}, initialMode: 'live'})
                  }
                  onValidate={props.onValidateHook}
                  onEdit={h => {
                    if (!isHookReadOnly(h)) props.onPushFrame({kind: 'builder', mode: 'edit', hook: h});
                  }}
                  onToggleEnable={h => props.onToggleEnable(h, true)}
                  onRequestRemove={h => {
                    if (!isHookReadOnly(h)) props.onPushFrame({kind: 'confirm-remove', hook: h});
                  }}
                  onOpenPermissions={props.onOpenPermissions}
                  onOpenPlugins={props.onOpenPlugins}
                  onBack={props.onPopFrame}
                />
              )}
            </Show>
          );
        }}
      </Match>

      <Match when={props.frame.kind === 'confirm-remove' ? props.frame : false}>
        {frame => {
          const hook = () => frame().hook;
          return (
            <OpenDialogConfirm
              title={t('Remove Hook', 'Xóa hook')}
              subtitle={formatHookScope(hook(), t)}
              message={(() => {
                const h = hook();
                const matcherPart = h.matcher ? ` (${safeText(h.matcher)})` : '';
                return t(
                  `Remove ${h.event}${matcherPart} from ${h.scope} settings?`,
                  `Xóa hook ${h.event}${matcherPart} khỏi cài đặt ${hookScopeLabel(h.scope, t)}?`,
                );
              })()}
              details={[
                t(`Command: ${safeText(hook().command)}`, `Lệnh: ${safeText(hook().command)}`),
                t(`Scope: ${formatHookScope(hook(), t)}`, `Phạm vi: ${formatHookScope(hook(), t)}`),
              ]}
              confirmLabel={t('Remove', 'Xóa')}
              cancelLabel={t('Cancel', 'Hủy')}
              confirmTone="error"
              defaultFocus="cancel"
              busy={props.busy}
              busyText={t('Removing hook…', 'Đang xóa hook…')}
              width={props.width}
              embedded={props.embedded}
              isActive={!props.busy}
              onConfirm={() => props.onConfirmRemove(hook().id)}
              onCancel={props.onPopFrame}
            />
          );
        }}
      </Match>

      <Match when={props.frame.kind === 'test' ? props.frame : false}>
        {frame => (
          <HookTestView
            target={frame().target}
            snapshot={props.snapshot}
            initialMode={frame().initialMode}
            width={props.width}
            embedded={props.embedded}
            busy={props.busy}
            isActive={!props.busy}
            onRunTest={opts => props.onRunTest(frame().target, opts)}
            onBack={props.onPopFrame}
          />
        )}
      </Match>

      <Match when={props.frame.kind === 'validate' ? props.frame : false}>
        {frame => (
          <HookValidateView
            title={frame().title}
            subtitle={frame().subtitle}
            ok={frame().ok}
            message={frame().message}
            issues={frame().issues}
            width={props.width}
            embedded={props.embedded}
            isActive={!props.busy}
            onClose={props.onPopFrame}
          />
        )}
      </Match>

      <Match when={props.frame.kind === 'template-install' ? props.frame : false}>
        {frame => (
          <TemplateInstallPicker
            template={frame().template}
            width={props.width}
            embedded={props.embedded}
            busy={props.busy}
            isActive={!props.busy}
            notice={props.notice}
            onInstall={props.onInstallTemplate}
            onCustomize={tpl => {
              props.onPopFrame();
              props.onPushFrame({
                kind: 'builder',
                mode: 'add',
                preset: {
                  scope: 'user',
                  event: tpl.event,
                  matcher: tpl.matcher,
                  definition: tpl.definition,
                  sourceLabel: t(`template "${tpl.name}"`, `mẫu "${hookTemplateCopy(tpl, t).name}"`),
                },
              });
            }}
            onDryRun={draft =>
              props.onPushFrame({kind: 'test', target: {kind: 'draft', ...draft}, initialMode: 'dry-run'})
            }
            onBack={props.onPopFrame}
          />
        )}
      </Match>

      <Match when={props.frame.kind === 'import-pick' ? props.frame : false}>
        {frame => (
          <ImportCandidatePicker
            row={frame().row}
            width={props.width}
            embedded={props.embedded}
            busy={props.busy}
            isActive={!props.busy}
            notice={props.notice}
            onImport={props.onImportItems}
            onCustomize={row => {
              props.onPopFrame();
              props.onPushFrame({
                kind: 'builder',
                mode: 'add',
                preset: {
                  scope: row.candidate.untrustedWorkspace || row.source.untrustedWorkspace ? 'local' : 'user',
                  event: row.candidate.event,
                  matcher: row.candidate.matcher,
                  definition: row.candidate.definition,
                  sourceLabel: row.source.label,
                },
              });
            }}
            onDryRun={draft =>
              props.onPushFrame({kind: 'test', target: {kind: 'draft', ...draft}, initialMode: 'dry-run'})
            }
            onBack={props.onPopFrame}
          />
        )}
      </Match>

      <Match when={props.frame.kind === 'add-choice'}>
        <AddHookChoiceView
          width={props.width}
          embedded={props.embedded}
          busy={props.busy}
          isActive={!props.busy}
          onChoose={choice => {
            if (choice === 'builder') props.onPushFrame({kind: 'builder', mode: 'add'});
            else props.onPushFrame({kind: 'paste-json'});
          }}
          onBack={props.onPopFrame}
        />
      </Match>

      <Match when={props.frame.kind === 'paste-json' ? props.frame : false}>
        {frame => (
          <PasteJsonHookView
            initialText={frame().initialText}
            autoParse={frame().autoParse}
            width={props.width}
            embedded={props.embedded}
            busy={props.busy}
            isActive={!props.busy}
            onParseSnippet={props.onParseSnippet}
            onImportParsed={props.onImportItems}
            onBack={props.onPopFrame}
          />
        )}
      </Match>

      <Match when={props.frame.kind === 'builder' ? props.frame : false}>
        {frame => (
          <HookFormView
            mode={frame().mode}
            editingHook={
              frame().mode === 'edit' ? (frame() as Extract<HooksStackFrame, {mode: 'edit'}>).hook : undefined
            }
            preset={frame().mode === 'add' ? (frame() as Extract<HooksStackFrame, {mode: 'add'}>).preset : undefined}
            width={props.width}
            embedded={props.embedded}
            busy={props.busy}
            isActive={!props.busy}
            notice={props.notice}
            onSave={props.onSaveHook}
            onTestDraft={draft =>
              props.onPushFrame({kind: 'test', target: {kind: 'draft', ...draft}, initialMode: 'dry-run'})
            }
            onOpenPasteJson={
              frame().mode === 'add'
                ? () => {
                    props.onPopFrame();
                    props.onPushFrame({kind: 'paste-json'});
                  }
                : undefined
            }
            onCancel={props.onPopFrame}
          />
        )}
      </Match>
    </Switch>
  );
}
