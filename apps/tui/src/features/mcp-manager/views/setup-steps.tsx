/** @jsxImportSource @opentui/solid */
import {Match, Switch} from 'solid-js';
import type {McpImportCandidate} from '@cosmew/sdk';
import {OpenDialogConfirm} from '../../../ui/dialog/open-dialog-confirm';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import {PasteSetup} from '../form/paste-view';
import {buildManualServerForm} from '../form/server-form-builders';
import {OpenMcpFormDialog} from '../form/server-form-view';
import {catalogInstalledServer} from '../presentation-actions';
import type {AddMethodOptionValue, McpStep} from '../types';
import type {McpManagerState} from '../hooks/use-mcp-manager';
import {McpCatalogInstallView, McpCatalogRecipesView} from './catalog-views';
import {buildAddMethodOptions} from '../logic/import-options';
import {CandidateReview} from './review-view';
import {McpRootViews} from './root-views';
import {McpProblemsView} from './server-info-views';

export interface McpSetupStepsProps {
  manager: McpManagerState;
  embedded?: boolean;
  readClipboard?: () => Promise<string | undefined>;
}

export function McpSetupSteps(props: McpSetupStepsProps) {
  return (
    <Switch
      fallback={<McpRootViews manager={props.manager} embedded={props.embedded} readClipboard={props.readClipboard} />}
    >
      <Match when={props.manager.stack.current().kind === 'server-form' ? props.manager.stack.current() : undefined}>
        {step => {
          const stepData = () => step() as Extract<McpStep, {kind: 'server-form'}>;
          return (
            <OpenMcpFormDialog
              form={stepData().form}
              width={props.manager.size.width}
              embedded={props.embedded}
              error={props.manager.message() || undefined}
              noticeTone={props.manager.noticeTone()}
              busy={props.manager.task.busy()}
              readClipboard={props.readClipboard}
              setForm={props.manager.updateCurrentForm}
              setMessage={props.manager.setMessage}
              onSubmit={props.manager.submitCurrentForm}
              onCancel={props.manager.cancelCurrentForm}
            />
          );
        }}
      </Match>

      <Match when={props.manager.stack.current().kind === 'add-method'}>
        <OpenDialogSelect<AddMethodOptionValue>
          width={props.manager.size.width}
          embedded={props.embedded}
          filterable={false}
          title={props.manager.tr('Add MCP server', 'Thêm máy chủ MCP')}
          subtitle={props.manager.tr('Choose setup method', 'Chọn cách thiết lập')}
          closeLabel={props.manager.tr('esc back', 'esc quay lại')}
          options={buildAddMethodOptions(props.manager.importNewCount(), props.manager.tr)}
          onSelect={opt => {
            if (opt.value === 'paste') return props.manager.openPaste('', false);
            if (opt.value === 'http')
              return buildManualServerForm('http', props.manager.formCallbacks, props.manager.tr);
            if (opt.value === 'stdio')
              return buildManualServerForm('stdio', props.manager.formCallbacks, props.manager.tr);
            if (opt.value === 'browse') {
              props.manager.stack.reset({kind: 'root'});
              props.manager.switchRootTab('Browse');
              return;
            }
            if (opt.value === 'import') {
              props.manager.stack.reset({kind: 'root'});
              props.manager.switchRootTab('Import');
            }
          }}
          onClose={() => props.manager.stack.pop()}
        />
      </Match>

      <Match when={props.manager.stack.current().kind === 'paste' ? props.manager.stack.current() : undefined}>
        {step => {
          const stepData = () => step() as Extract<McpStep, {kind: 'paste'}>;
          return (
            <PasteSetup
              width={props.manager.size.width}
              embedded={props.embedded}
              snapshot={props.manager.snapshot()}
              readClipboard={props.readClipboard}
              onSnapshot={props.manager.handleSetupSnapshot}
              onAdded={props.manager.handleSetupAdded}
              initialSnippet={stepData().initialSnippet}
              autoParse={stepData().autoParse}
              draftText={props.manager.pasteDraftText}
              onDraftTextChange={props.manager.setPasteDraftText}
              onOpenManual={transport =>
                buildManualServerForm(transport, props.manager.formCallbacks, props.manager.tr)
              }
              onOpenReview={(candidates: McpImportCandidate[], problems: string[]) => {
                props.manager.stack.replace({...stepData(), autoParse: false});
                props.manager.stack.push({
                  kind: 'review',
                  mode: 'paste',
                  groups: [
                    {
                      items: candidates.map(candidate => ({
                        candidate,
                        alreadyConfigured:
                          props.manager
                            .snapshot()
                            ?.servers.some(
                              server =>
                                server.name === candidate.name ||
                                (candidate.config.transport === 'http' && server.endpoint === candidate.config.url),
                            ) ?? false,
                      })),
                    },
                  ],
                  problems,
                });
              }}
              onBack={() => {
                props.manager.setPasteDraftText('');
                props.manager.stack.pop();
              }}
            />
          );
        }}
      </Match>

      <Match when={props.manager.stack.current().kind === 'review' ? props.manager.stack.current() : undefined}>
        {step => {
          const stepData = () => step() as Extract<McpStep, {kind: 'review'}>;
          return (
            <CandidateReview
              width={props.manager.size.width}
              embedded={props.embedded}
              snapshot={props.manager.snapshot()}
              readClipboard={props.readClipboard}
              onSnapshot={props.manager.handleSetupSnapshot}
              onAdded={props.manager.handleSetupAdded}
              mode={stepData().mode}
              groups={stepData().groups}
              problems={stepData().problems}
              onBack={() => props.manager.stack.pop()}
            />
          );
        }}
      </Match>

      <Match
        when={props.manager.stack.current().kind === 'catalog-recipes' ? props.manager.stack.current() : undefined}
      >
        {step => {
          const stepData = () => step() as Extract<McpStep, {kind: 'catalog-recipes'}>;
          return (
            <McpCatalogRecipesView
              catalog={stepData().catalog}
              installedServer={catalogInstalledServer(stepData().catalog, props.manager.servers())}
              existingNames={props.manager.existingNames}
              width={props.manager.size.width}
              embedded={props.embedded}
              onChooseRecipe={recipe => props.manager.chooseCatalogRecipe(stepData().catalog, recipe)}
              onClose={() => props.manager.stack.pop()}
            />
          );
        }}
      </Match>

      <Match
        when={props.manager.stack.current().kind === 'catalog-install' ? props.manager.stack.current() : undefined}
      >
        {step => {
          const stepData = () => step() as Extract<McpStep, {kind: 'catalog-install'}>;
          return (
            <McpCatalogInstallView
              catalog={stepData().catalog}
              recipe={stepData().recipe}
              name={stepData().name}
              existingNames={props.manager.existingNames}
              width={props.manager.size.width}
              embedded={props.embedded}
              busy={props.manager.task.busy()}
              notice={props.manager.rootNotice()}
              readClipboard={props.readClipboard}
              onUpdateName={name => props.manager.stack.replace({...stepData(), name})}
              onRun={action => props.manager.actions.run(action)}
              onClose={() => props.manager.stack.pop()}
            />
          );
        }}
      </Match>

      <Match when={props.manager.stack.current().kind === 'problems'}>
        <McpProblemsView
          problems={props.manager.snapshot()?.problems ?? []}
          configPath={props.manager.snapshot()?.configPath ?? ''}
          width={props.manager.size.width}
          embedded={props.embedded}
          busy={props.manager.task.busy()}
          onRefresh={() => props.manager.actions.refresh()}
          onClose={() => props.manager.stack.pop()}
        />
      </Match>

      <Match when={props.manager.stack.current().kind === 'confirm' ? props.manager.stack.current() : undefined}>
        {step => {
          const stepData = () => step() as Extract<McpStep, {kind: 'confirm'}>;
          return (
            <OpenDialogConfirm
              width={props.manager.size.width}
              embedded={props.embedded}
              title={stepData().request.title}
              message={stepData().request.message}
              details={stepData().request.details}
              confirmLabel={stepData().request.confirmLabel}
              cancelLabel={props.manager.tr('Cancel', 'Hủy')}
              confirmTone={stepData().request.confirmTone ?? 'accent'}
              defaultFocus={stepData().request.defaultFocus ?? 'confirm'}
              busy={props.manager.task.busy()}
              busyText={props.manager.actions.progress() || props.manager.tr('Working…', 'Đang xử lý…')}
              onConfirm={() => props.manager.actions.run(stepData().request.action)}
              onCancel={() => {
                const restore = stepData().returnForm;
                props.manager.stack.pop();
                if (restore) props.manager.stack.push({kind: 'server-form', form: restore});
              }}
            />
          );
        }}
      </Match>
    </Switch>
  );
}
