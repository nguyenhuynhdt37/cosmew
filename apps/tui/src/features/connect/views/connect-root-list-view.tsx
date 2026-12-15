/** @jsxImportSource @opentui/solid */
import type {Account} from '@cosmew/contracts';
import {createMemo} from 'solid-js';
import {createKeybindings} from '../../../contexts/keymap';
import {useOverlay} from '../../../contexts/overlay';
import {useTerminalSize} from '../../../contexts/terminal-size';
import {useUiText} from '../../../contexts/ui-language';
import {Box} from '../../../ui/primitives/primitives';
import {ClickableFooterBar} from '../../../ui/layout/action-bar';
import {ListPicker, type PickerItem} from '../../../ui/input/list-picker';
import {MasterDetailPane, useMasterDetailFocus} from '../../../ui/layout/master-detail';
import {
  StudioOverview,
  StudioTabs,
  type StudioOverviewSegment,
  type StudioTabItem,
} from '../../../ui/layout/studio-chrome';
import {useDialogFullScreen, useDialogRows} from '../../../ui/dialog/dialog-layout';
import {Dialog, useDialogSize} from '../../../ui/dialog/picker-dialog';
import type {ConnectDialogViewProps, ConnectStudioTab} from '../view-types';
import {ConnectStepInfo} from './auth-shared';
import {ConnectRootInspector} from './connect-inspector';
import {buildConnectInspectorActions, buildConnectRootFooterItems} from './connect-view-helpers';

export function ConnectRootListView(props: {
  view: ConnectDialogViewProps;
  stepTitle: string;
  selectionKey: string;
  showTopTabs: boolean;
  canSplitList: boolean;
  searchable: boolean;
  showCatalogCounts: boolean;
  allAccounts: readonly Account[];
  connectedCount: number;
  brokenAccountCount: number;
  highlightedChoice: PickerItem | undefined;
  listVisibleRows: number;
  onHighlight: (id: string) => void;
}) {
  const router = useOverlay();
  const terminal = useTerminalSize();
  const dialogRows = useDialogRows();
  const fullScreen = useDialogFullScreen();
  const size = useDialogSize(props.view.dialogProps);
  const copy = useUiText(
    {providers: 'Search providers', accounts: 'Search accounts'},
    {providers: 'Tìm nhà cung cấp', accounts: 'Tìm tài khoản'},
  );

  const st = () => props.view.state;
  const infoIntegration = () =>
    ['method', 'secret', 'env'].includes(st().step) ? props.view.integrationFor(st().providerId) : undefined;

  const studioTabs = createMemo<readonly StudioTabItem<ConnectStudioTab>[]>(() => [
    {id: 'provider', label: 'Providers', count: props.view.integrations.length},
    {
      id: 'accounts',
      label: 'Connected',
      compactLabel: 'Accounts',
      count: props.connectedCount,
      attention: props.brokenAccountCount > 0,
    },
    {id: 'custom', label: '+ Custom Provider', compactLabel: '+ Custom'},
  ]);

  const overviewSegments = createMemo<readonly StudioOverviewSegment[]>(() => {
    const segments: StudioOverviewSegment[] = [
      {
        label: `${props.view.integrations.length} ${props.view.integrations.length === 1 ? 'provider' : 'providers'}`,
        tone: 'info',
      },
    ];
    if (props.brokenAccountCount > 0) {
      segments.push({label: `${props.brokenAccountCount} need attention`, tone: 'warning'});
    }
    return segments;
  });

  const selectStudioTab = (next: ConnectStudioTab) => {
    if (props.view.busy) return;
    if (next === 'custom') {
      props.view.onActivate('__custom');
      return;
    }
    if (next !== st().step) props.view.onSwitchView?.(next);
  };

  const inspectorActions = createMemo(() =>
    buildConnectInspectorActions({
      step: st().step,
      item: props.highlightedChoice,
      busy: props.view.busy,
      onActivate: props.view.onActivate,
      onSwitchView: props.view.onSwitchView,
    }),
  );

  const focus = useMasterDetailFocus({
    enabled: () => props.canSplitList,
    actions: inspectorActions,
    isInputBusy: () => props.view.busy,
  });

  createKeybindings(
    {
      Tabs: {
        'tabs:next': stroke => {
          if (stroke.key === 'right' || !props.view.onSwitchView) return false;
          props.view.onSwitchView(st().step === 'provider' ? 'accounts' : 'provider');
        },
        'tabs:previous': stroke => {
          if (stroke.key === 'left' || !props.view.onSwitchView) return false;
          props.view.onSwitchView(st().step === 'provider' ? 'accounts' : 'provider');
        },
      },
    },
    {isActive: () => props.showTopTabs && !props.view.busy && !focus.detailFocused()},
  );

  const rootFooterItems = createMemo(() =>
    buildConnectRootFooterItems({
      step: st().step,
      isSplit: props.canSplitList,
      detailFocused: focus.detailFocused(),
      actionCursor: focus.actionCursor(),
      hasInspectorActions: inspectorActions().length > 0,
      hasDialogCancel: Boolean(props.view.dialogProps.onCancel),
      width: size.width,
      highlighted: props.highlightedChoice,
      busy: props.view.busy,
      hasSwitchView: Boolean(props.view.onSwitchView),
      onInvokeAction: idx => focus.invokeAction(idx),
      onFocusMaster: () => focus.focusMaster(),
      onFocusDetail: () => focus.focusDetail(0),
      onActivateHighlighted: () => {
        const current = props.highlightedChoice;
        if (current && !current.disabled && !props.view.busy) props.view.onActivate(current.id);
      },
      onSwitchView: props.view.onSwitchView,
      onCancel: props.view.onCancel,
    }),
  );

  const savedRootSelection = router.selections.get(props.selectionKey);
  const rootInitialCursor = Math.max(
    0,
    props.view.choices.findIndex(item => item.id === savedRootSelection),
  );

  return (
    <Dialog
      title={props.stepTitle}
      width={size.width}
      visibleRows={size.visibleRows}
      onClose={props.view.onCancel}
      message={props.view.message}
      footer={<ClickableFooterBar wrap items={rootFooterItems()} isActive={!props.view.busy} />}
    >
      <Box
        flexDirection="column"
        width="100%"
        minWidth={0}
        flexGrow={fullScreen() ? 1 : undefined}
        minHeight={fullScreen() ? 0 : undefined}
      >
        <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
          {props.showTopTabs ? (
            <StudioTabs
              tabs={studioTabs()}
              selected={st().step === 'accounts' ? 'accounts' : 'provider'}
              onSelect={selectStudioTab}
              width={size.width}
              hint="Tab/Shift+Tab switch · Click any tab"
              isActive={!props.view.busy}
            />
          ) : null}
          {props.showTopTabs ? (
            <StudioOverview
              total={`${props.connectedCount} connected`}
              segments={overviewSegments()}
              width={size.width}
            />
          ) : null}
          <ConnectStepInfo state={st()} integration={infoIntegration()} />
        </Box>
        <MasterDetailPane
          width={Math.max(20, size.width - 4)}
          rows={dialogRows() ?? terminal().rows}
          minSplitWidth={88}
          masterRatio={0.5}
          masterMin={44}
          focus={focus}
          actions={inspectorActions()}
          master={(_masterWidth, _split) => (
            <ListPicker
              items={props.view.choices}
              isActive={!props.view.busy && !focus.detailFocused()}
              filterable={props.searchable}
              showSearch={st().step === 'provider'}
              keepDescriptions={props.showCatalogCounts}
              placeholder={st().step === 'provider' ? copy().providers : copy().accounts}
              empty={st().step === 'accounts' ? 'No connected accounts yet.' : undefined}
              visibleRows={props.listVisibleRows}
              initialCursor={rootInitialCursor}
              hint={false}
              onHighlight={item => {
                router.selections.set(props.selectionKey, item.id);
                props.onHighlight(item.id);
              }}
              onCancel={props.view.onCancel}
              onSelect={item => {
                if (!props.view.busy) props.view.onActivate(item.id);
              }}
            />
          )}
          detail={detailWidth => (
            <ConnectRootInspector
              step={st().step}
              detailWidth={detailWidth}
              item={props.highlightedChoice}
              accounts={props.allAccounts}
              integrationFor={props.view.integrationFor}
              actions={inspectorActions()}
              detailFocused={focus.detailFocused()}
              actionCursor={focus.actionCursor()}
              busy={props.view.busy}
              onInvokeAction={idx => focus.invokeAction(idx)}
              onActivate={props.view.onActivate}
            />
          )}
        />
      </Box>
    </Dialog>
  );
}
