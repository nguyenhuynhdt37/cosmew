/** @jsxImportSource @opentui/solid */
import {createMemo, createSignal, Match, Switch} from 'solid-js';
import {useClient} from '../../../contexts/client';
import {useOverlay} from '../../../contexts/overlay';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useUiLanguage, useUiText} from '../../../contexts/ui-language';
import {Box} from '../../../ui/primitives/primitives';
import {BreadcrumbBar, ClickableFooterBar} from '../../../ui/layout/action-bar';
import {ListPicker} from '../../../ui/input/list-picker';
import {MasterDetailPane, canSplitMasterDetail} from '../../../ui/layout/master-detail';
import {useDialogFullScreen, useDialogRows} from '../../../ui/dialog/dialog-layout';
import {Dialog, PickerDialog, useDialogSize} from '../../../ui/dialog/picker-dialog';
import {connectStepTitle, isBrokenAccountStatus} from '../constants';
import type {ConnectDialogViewProps} from '../view-types';
import {ConnectStepInfo, ConnectSubStepDetail, useOnboardingPickerProps} from './auth-shared';
import {ConnectRootListView} from './connect-root-list-view';
import {buildConnectSubStepListFooterItems, computeConnectListVisibleRows} from './connect-view-helpers';

export function ConnectListView(props: ConnectDialogViewProps) {
  const client = useClient();
  const router = useOverlay();
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const size = useDialogSize(props.dialogProps);
  const {language} = useUiLanguage();
  const isVi = () => language() === 'vi';
  const copy = useUiText(
    {providers: 'Search providers', accounts: 'Search accounts'},
    {providers: 'Tìm nhà cung cấp', accounts: 'Tìm tài khoản'},
  );
  const [highlightedId, setHighlightedId] = createSignal<string>();

  const st = () => props.state;
  const selectionKey = () => connectStepTitle(st(), props.onOnboardingDone);
  const stepTitle = () => connectStepTitle(st(), props.onOnboardingDone, isVi());
  const isRootListStep = () => st().step === 'provider' || st().step === 'accounts';
  const showTopTabs = () => Boolean(!props.onboardingStep && isRootListStep() && props.onSwitchView);
  const isSubStep = () => !props.onboardingStep && !isRootListStep() && st().step !== 'busy';
  const searchable = () => st().step === 'provider' || st().step === 'accounts';
  const showCatalogCounts = () => st().step === 'provider' && props.integrations.some(i => i.modelsDev);
  const allAccounts = () => props.accounts ?? client.listAccounts();
  const connectedCount = createMemo(
    () => props.connectedCount ?? allAccounts().filter(a => a.status !== 'logged-out').length,
  );
  const brokenAccountCount = createMemo(
    () => props.brokenAccountCount ?? allAccounts().filter(a => isBrokenAccountStatus(a.status)).length,
  );
  const onboardingPicker = useOnboardingPickerProps({
    onboardingStep: () => props.onboardingStep,
    dialogProps: () => props.dialogProps,
    step: () => st().step,
  });

  const infoIntegration = () =>
    ['method', 'secret', 'env'].includes(st().step) ? props.integrationFor(st().providerId) : undefined;
  const renderInfo = () => <ConnectStepInfo state={st()} integration={infoIntegration()} />;

  const canSplitList = () =>
    !props.onboardingStep &&
    isRootListStep() &&
    canSplitMasterDetail(Math.max(20, size.width - 4), dialogRows() ?? terminal().rows, 88, 18);

  const canSplitSubStep = () =>
    isSubStep() && canSplitMasterDetail(Math.max(20, size.width - 4), dialogRows() ?? terminal().rows, 88, 18);

  const highlightedChoice = createMemo(
    () => props.choices.find(item => item.id === highlightedId()) ?? props.choices[0],
  );

  const subStepListFooterItems = createMemo(() =>
    buildConnectSubStepListFooterItems({
      step: st().step,
      highlighted: highlightedChoice(),
      busy: props.busy,
      onActivateHighlighted: () => {
        const current = highlightedChoice();
        if (current && !current.disabled && !props.busy) props.onActivate(current.id);
      },
      onCancel: props.onCancel,
    }),
  );

  const distinctChoiceGroups = createMemo(() => {
    const groups = new Set<string>();
    for (const item of props.choices) {
      if (item.group) groups.add(item.group);
    }
    return groups.size;
  });

  const listVisibleRows = () =>
    computeConnectListVisibleRows({
      state: st(),
      onboardingStep: props.onboardingStep,
      fullScreen: fullScreen(),
      screenBudget: dialogRows(),
      width: size.width,
      terminalRows: terminal().rows,
      showTopTabs: showTopTabs(),
      isSubStep: isSubStep(),
      brokenAccountCount: brokenAccountCount(),
      infoIntegration: infoIntegration(),
      searchable: searchable(),
      choicesLength: props.choices.length,
      hasMessage: Boolean(props.message),
      distinctChoiceGroups: distinctChoiceGroups(),
      dialogVisibleRows: props.dialogProps.visibleRows,
      sizeVisibleRows: size.visibleRows,
      onboardingVisibleRows: onboardingPicker.visibleRows,
      showCatalogCounts: showCatalogCounts(),
    });

  const initialListItem = () => {
    const current = st();
    if (current.step === 'confirm' || current.step === 'confirm-remove-provider') return 'cancel';
    if (current.step === 'custom-protocol') return current.custom.protocol;
    if (current.step === 'custom-auth') return current.custom.authChoice;
    return undefined;
  };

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

  return (
    <Switch
      fallback={
        <PickerDialog
          title={stepTitle()}
          {...props.dialogProps}
          {...onboardingPicker}
          visibleRows={
            showCatalogCounts() && terminal().rows < 18
              ? Math.min(onboardingPicker.visibleRows ?? 8, Math.max(2, terminal().rows - (showTopTabs() ? 13 : 12)))
              : onboardingPicker.visibleRows
          }
          filterable={searchable()}
          showSearch={st().step === 'provider'}
          keepDescriptions={showCatalogCounts()}
          placeholder={st().step === 'provider' ? copy().providers : copy().accounts}
          hint={props.hintFor(st().step)}
          message={props.message}
          items={props.choices}
          rememberSelection={st().step === 'confirm' || st().step === 'confirm-remove-provider' ? false : undefined}
          initialItem={initialListItem()}
          onCancel={props.onCancel}
          onSelect={item => {
            if (!props.busy) props.onActivate(item.id);
          }}
        >
          {renderBreadcrumb()}
          {renderInfo()}
        </PickerDialog>
      }
    >
      <Match when={showTopTabs() || canSplitList()}>
        <ConnectRootListView
          view={props}
          stepTitle={stepTitle()}
          selectionKey={selectionKey()}
          showTopTabs={showTopTabs()}
          canSplitList={canSplitList()}
          searchable={searchable()}
          showCatalogCounts={showCatalogCounts()}
          allAccounts={allAccounts()}
          connectedCount={connectedCount()}
          brokenAccountCount={brokenAccountCount()}
          highlightedChoice={highlightedChoice()}
          listVisibleRows={listVisibleRows()}
          onHighlight={setHighlightedId}
        />
      </Match>

      <Match when={canSplitSubStep()}>
        {(() => {
          const initialItem = initialListItem();
          const remember =
            st().step !== 'confirm' &&
            st().step !== 'confirm-remove-provider' &&
            initialItem !== 'cancel' &&
            props.choices[0]?.id !== 'cancel';
          const initialCursor = Math.max(
            0,
            props.choices.findIndex(
              item => item.id === (initialItem ?? (remember ? router.selections.get(selectionKey()) : undefined)),
            ),
          );
          return (
            <Dialog
              title={stepTitle()}
              width={size.width}
              visibleRows={size.visibleRows}
              onClose={props.onCancel}
              message={props.message}
              footer={<ClickableFooterBar wrap items={subStepListFooterItems()} isActive={!props.busy} />}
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
                  {renderInfo()}
                </Box>
                <MasterDetailPane
                  width={Math.max(20, size.width - 4)}
                  rows={dialogRows() ?? terminal().rows}
                  minSplitWidth={88}
                  minSplitRows={18}
                  masterRatio={0.48}
                  masterMin={40}
                  arrowFocus={false}
                  master={() => (
                    <ListPicker
                      items={props.choices}
                      isActive={!props.busy}
                      filterable={false}
                      visibleRows={listVisibleRows()}
                      initialCursor={initialCursor}
                      hint={false}
                      onHighlight={item => {
                        if (remember) router.selections.set(selectionKey(), item.id);
                        setHighlightedId(item.id);
                      }}
                      onCancel={props.onCancel}
                      onSelect={item => {
                        if (!props.busy) props.onActivate(item.id);
                      }}
                    />
                  )}
                  detail={detailWidth => (
                    <ConnectSubStepDetail
                      state={st()}
                      width={detailWidth}
                      integrationFor={props.integrationFor}
                      hasCustomApiKey={props.hasCustomApiKey}
                      highlightedOption={highlightedChoice()}
                    />
                  )}
                />
              </Box>
            </Dialog>
          );
        })()}
      </Match>
    </Switch>
  );
}
