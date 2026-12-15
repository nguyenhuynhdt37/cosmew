/** @jsxImportSource @opentui/solid */
import {
  OpenDialogDetailStrip,
  OpenDialogFooter,
  OpenDialogHeader,
  OpenDialogLayout,
  OpenDialogTabs,
} from '../open-dialog';
import {OpenDialogSelectListView} from './list-view';
import {OpenDialogSelectSearchLine} from './row-view';
import type {OpenDialogSelectProps} from './types';
import {useOpenDialogSelect} from './use-open-dialog-select';

/**
 * Full-viewport 1-column selection studio with OpenCode's exact interaction grammar:
 * always-on live fuzzy search + simultaneous ↑/↓ navigation, full-bleed `┃` active row,
 * contextual `Space` toggle, `Enter` direct action, fixed detail strip, and raised 2-group footer.
 */
export function OpenDialogSelect<T = string, TTab extends string = string>(props: OpenDialogSelectProps<T, TTab>) {
  const ctrl = useOpenDialogSelect(props);

  const renderSearchLine = () => (
    <OpenDialogSelectSearchLine
      queryText={ctrl.queryText()}
      searchWindow={ctrl.searchWindow()}
      placeholder={ctrl.searchPlaceholder()}
    />
  );

  return (
    <OpenDialogLayout
      width={props.width}
      embedded={props.embedded}
      header={
        <OpenDialogHeader
          title={props.title}
          subtitle={props.subtitle}
          left={ctrl.searchInTitle() ? renderSearchLine() : undefined}
          closeLabel={props.closeLabel ?? (ctrl.queryText().length > 0 ? ctrl.tr('esc clear', 'esc xóa') : 'esc')}
          width={props.width}
          isActive={props.isActive}
          onClose={ctrl.handleHeaderClose}
        />
      }
      tabs={
        props.tabs && props.selectedTab && props.onSelectTab ? (
          <OpenDialogTabs
            tabs={props.tabs}
            selected={props.selectedTab}
            onSelect={props.onSelectTab}
            width={props.width}
            isActive={props.isActive}
          />
        ) : undefined
      }
      subheader={props.subheader}
      detail={
        <OpenDialogDetailStrip
          lines={ctrl.resolvedDetailLines()}
          notice={props.notice}
          width={props.width}
          inset={ctrl.inset()}
        />
      }
      footer={
        <OpenDialogFooter
          width={props.width}
          inset={ctrl.inset()}
          isActive={props.isActive}
          secondary={ctrl.footerActions().secondary}
          primary={ctrl.footerActions().primary}
        />
      }
    >
      <OpenDialogSelectListView
        width={props.width}
        inset={ctrl.inset()}
        enabled={ctrl.enabled}
        filterable={ctrl.filterable}
        searchInTitle={ctrl.searchInTitle}
        loading={props.loading}
        loadingText={props.loadingText}
        emptyText={props.emptyText}
        noMatchText={props.noMatchText}
        current={props.current}
        queryText={ctrl.queryText}
        filtered={ctrl.filtered}
        displayRows={ctrl.displayRows}
        activeIndex={ctrl.activeIndex}
        hasCurrentSlot={ctrl.hasCurrentSlot}
        inputMode={ctrl.inputMode}
        setMouseMode={ctrl.setMouseMode}
        mouseState={ctrl.mouseState}
        renderSearchLine={renderSearchLine}
        onViewportRowsChange={ctrl.setViewportRows}
        moveBy={ctrl.moveBy}
        selectIndex={ctrl.selectIndex}
        activate={ctrl.activate}
      />
    </OpenDialogLayout>
  );
}
