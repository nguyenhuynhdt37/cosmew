/** @jsxImportSource @opentui/solid */
import {createMemo, Show} from 'solid-js';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useUiLanguage, useUiText} from '../../../contexts/ui-language';
import {Box} from '../../../ui/primitives/primitives';
import {BreadcrumbBar, ClickableFooterBar, PillBar} from '../../../ui/layout/action-bar';
import {KeyHint} from '../../../ui/input/key-hint';
import {MasterDetailPane, canSplitMasterDetail} from '../../../ui/layout/master-detail';
import {useDialogFullScreen, useDialogRows} from '../../../ui/dialog/dialog-layout';
import {Dialog, TextEntry, useDialogSize} from '../../../ui/dialog/picker-dialog';
import {connectEntryLabel, connectStepTitle, customInitialValue, STEP_HINTS, VI_STEP_HINTS} from '../constants';
import type {ConnectDialogViewProps} from '../view-types';
import {ConnectStepInfo, ConnectSubStepDetail} from './auth-shared';
import {buildConnectSubStepEntryFooterItems, buildCopyUrlPills} from './connect-view-helpers';

export function ConnectBusyView(props: ConnectDialogViewProps) {
  const size = useDialogSize(props.dialogProps);
  const copy = useUiText(
    {
      connecting: 'Connecting',
      cancel: 'cancel',
      copyUrl: 'copy URL · Esc cancel',
    },
    {
      connecting: 'Đang kết nối',
      cancel: 'hủy',
      copyUrl: 'sao chép URL · Esc hủy',
    },
  );
  const pills = () => buildCopyUrlPills(props.state, props.onCopyUrl);
  const infoIntegration = () =>
    ['method', 'secret', 'env'].includes(props.state.step) ? props.integrationFor(props.state.providerId) : undefined;

  return (
    <Dialog
      title={copy().connecting}
      {...props.dialogProps}
      step={props.onboardingStep}
      onClose={props.onboardingStep ? undefined : props.onCancel}
      message={props.message}
    >
      <ConnectStepInfo state={props.state} integration={infoIntegration()} />
      <Show when={!props.onboardingStep && pills().length > 0}>
        <PillBar items={pills()} isActive compact={size.width < 52} />
      </Show>
      <Show when={props.state.authChallenge?.authorizationURL} fallback={<KeyHint keys="Esc" label={copy().cancel} />}>
        <KeyHint keys="c / Ctrl+Y" label={copy().copyUrl} />
      </Show>
    </Dialog>
  );
}

export function ConnectEntryView(props: ConnectDialogViewProps) {
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const size = useDialogSize(props.dialogProps);
  const {language} = useUiLanguage();
  const isVi = () => language() === 'vi';

  const st = () => props.state;
  const stepTitle = () => connectStepTitle(st(), props.onOnboardingDone, isVi());
  const isRootListStep = () => st().step === 'provider' || st().step === 'accounts';
  const isSubStep = () => !props.onboardingStep && !isRootListStep() && st().step !== 'busy';
  const canSplitSubStep = () =>
    isSubStep() && canSplitMasterDetail(Math.max(20, size.width - 4), dialogRows() ?? terminal().rows, 88, 18);

  const isSecretStep = () => st().step === 'secret' || st().step === 'custom-api-key' || st().step === 'oauth';
  const initialValue = () =>
    st().step === 'env' || st().step === 'rename' ? st().draft : (customInitialValue(st()) ?? '');
  const pills = () => buildCopyUrlPills(st(), props.onCopyUrl);
  const infoIntegration = () =>
    ['method', 'secret', 'env'].includes(st().step) ? props.integrationFor(st().providerId) : undefined;

  const footerItems = createMemo(() =>
    buildConnectSubStepEntryFooterItems({
      state: st(),
      busy: props.busy,
      onCopyUrl: props.onCopyUrl,
      onCancel: props.onCancel,
    }),
  );

  const renderBreadcrumb = () =>
    isSubStep() ? (
      <BreadcrumbBar
        backLabel="Back"
        current={stepTitle()}
        onBack={props.onCancel}
        isActive={!props.busy}
        compact={size.width < 52}
      />
    ) : null;

  const renderEntry = (entryWidth?: number) => (
    <TextEntry
      label={connectEntryLabel(st(), isVi())}
      width={entryWidth}
      initialValue={initialValue()}
      clearOnSubmit={false}
      validate={props.validateInput}
      hidden={isSecretStep()}
      revealLast={st().step === 'secret' || st().step === 'custom-api-key' ? 4 : 0}
      stripWhitespace={
        isSecretStep() ||
        st().step === 'env' ||
        st().step === 'custom-env' ||
        st().step === 'custom-url' ||
        st().step === 'custom-id'
      }
      maxLength={isSecretStep() ? 8192 : 2048}
      allowEmpty={st().step === 'custom-api-key' && Boolean(st().custom.editingId)}
      hint={(isVi() ? VI_STEP_HINTS : STEP_HINTS)[st().step]}
      readClipboard={props.readClipboard}
      onCancel={props.onCancel}
      onSubmit={props.onSubmit}
    />
  );

  return (
    <Show
      when={canSplitSubStep()}
      fallback={
        <Dialog title={stepTitle()} {...props.dialogProps} step={props.onboardingStep} message={props.message}>
          {renderBreadcrumb()}
          <ConnectStepInfo state={st()} integration={infoIntegration()} />
          <Show when={!props.onboardingStep && pills().length > 0}>
            <PillBar items={pills()} isActive={!props.busy} compact={size.width < 52} />
          </Show>
          {renderEntry()}
        </Dialog>
      }
    >
      <Dialog
        title={stepTitle()}
        {...props.dialogProps}
        step={props.onboardingStep}
        onClose={props.onCancel}
        message={props.message}
        footer={<ClickableFooterBar wrap items={footerItems()} isActive={!props.busy} />}
      >
        <Box
          flexDirection="column"
          width="100%"
          minWidth={0}
          flexGrow={fullScreen() ? 1 : undefined}
          minHeight={fullScreen() ? 0 : undefined}
        >
          <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
            {renderBreadcrumb()}
            <ConnectStepInfo state={st()} integration={infoIntegration()} />
            <Show when={pills().length > 0}>
              <PillBar items={pills()} isActive={!props.busy} compact={size.width < 52} />
            </Show>
          </Box>
          <MasterDetailPane
            width={Math.max(20, size.width - 4)}
            rows={dialogRows() ?? terminal().rows}
            minSplitWidth={88}
            minSplitRows={18}
            masterRatio={0.5}
            masterMin={42}
            arrowFocus={false}
            master={masterWidth => renderEntry(masterWidth)}
            detail={detailWidth => (
              <ConnectSubStepDetail
                state={st()}
                width={detailWidth}
                integrationFor={props.integrationFor}
                hasCustomApiKey={props.hasCustomApiKey}
              />
            )}
          />
        </Box>
      </Dialog>
    </Show>
  );
}
