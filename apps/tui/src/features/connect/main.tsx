/** @jsxImportSource @opentui/solid */
import {Match, Show, Switch} from 'solid-js';
import {useUiLanguage} from '../../contexts/ui-language';
import {connectStepTitle} from './constants';
import type {ConnectDialogProps, ConnectDialogViewProps} from './view-types';
import {useConnect} from './use-connect';
import {ConnectBusyView, ConnectEntryView} from './views/auth-entry-view';
import {useOnboardingPickerProps} from './views/auth-shared';
import {ConnectListView} from './views/connect-list-view';
import {CustomModelsPickView} from './wizard/custom-models-pick-view';

function ConnectDialogView(props: ConnectDialogViewProps) {
  const {language} = useUiLanguage();
  const onboardingPicker = useOnboardingPickerProps({
    onboardingStep: () => props.onboardingStep,
    dialogProps: () => props.dialogProps,
    step: () => props.state.step,
  });

  return (
    <Switch fallback={<ConnectEntryView {...props} />}>
      <Match when={props.state.step === 'custom-models-pick'}>
        <CustomModelsPickView
          title={connectStepTitle(props.state, props.onOnboardingDone, language() === 'vi')}
          dialogProps={props.dialogProps}
          state={props.state}
          hasCustomApiKey={props.hasCustomApiKey}
          busy={props.busy}
          onboardingStep={onboardingPicker.step}
          visibleRows={onboardingPicker.visibleRows}
          footer={onboardingPicker.footer}
          hint={props.hintFor('custom-models-pick')}
          message={props.message}
          models={props.state.custom.fetchedModels}
          onCancel={props.onCancel}
          onSelectId={id => {
            if (!props.busy) props.onActivate(id);
          }}
        />
      </Match>
      <Match when={props.state.step === 'busy'}>
        <ConnectBusyView {...props} />
      </Match>
      <Match when={props.choices.length > 0 || props.state.step === 'accounts'}>
        <ConnectListView {...props} />
      </Match>
    </Switch>
  );
}

export function ConnectDialog(props: ConnectDialogProps) {
  const vm = useConnect(props);

  return (
    <Show when={`${vm.state().step}:${vm.state().providerId ?? ''}:${vm.state().custom.editingId ?? ''}`} keyed>
      {_ => (
        <ConnectDialogView
          state={vm.state()}
          dialogProps={props}
          onboardingStep={props.onboardingStep}
          onOnboardingDone={props.onOnboardingDone}
          integrations={vm.integrations()}
          accounts={vm.accounts()}
          integrationFor={vm.integrationFor}
          choices={vm.choices()}
          message={vm.message()}
          hintFor={vm.hintFor}
          readClipboard={props.readClipboard}
          validateInput={vm.validateInput}
          busy={vm.busy()}
          connectedCount={vm.connectedCount()}
          brokenAccountCount={vm.brokenAccountCount()}
          hasCustomApiKey={vm.hasCustomApiKey()}
          onCopyUrl={vm.copySignInUrl}
          onSwitchView={vm.switchView}
          onCancel={vm.goBack}
          onActivate={vm.activate}
          onSubmit={vm.submit}
        />
      )}
    </Show>
  );
}
