/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {Box, Text} from '../../ui/primitives/primitives';
import {ClickableFooterBar, PillBar} from '../../ui/layout/action-bar';
import {MasterDetailPane} from '../../ui/layout/master-detail';
import {SearchBox} from '../../ui/input/search-box';
import {Dialog} from '../../ui/dialog/picker-dialog';
import type {CommandPaletteDialogProps} from './types';
import {usePalette} from './use-palette';
import {PaletteCommandInspector} from './views/palette-inspector';
import {PaletteCommandList} from './views/palette-list-view';

export function CommandPaletteDialog(props: CommandPaletteDialogProps) {
  const vm = usePalette(props);

  return (
    <Dialog
      title={vm.tr('Command Palette', 'Bảng lệnh')}
      width={vm.size.width}
      onClose={props.onClose}
      message={vm.notice() || undefined}
      footer={<ClickableFooterBar wrap items={vm.footerItems()} isActive={vm.enabled()} />}
    >
      <Box
        flexDirection="column"
        width="100%"
        minWidth={0}
        flexGrow={vm.fullScreen() ? 1 : undefined}
        minHeight={vm.fullScreen() ? 0 : undefined}
        onMouseScroll={event => {
          if (vm.enabled() && event.scroll) vm.move(event.scroll.direction === 'up' ? -1 : 1);
        }}
      >
        <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
          <Show
            when={!vm.compact()}
            fallback={
              <Text wrap="truncate-end" color={vm.query() ? undefined : vm.ui.color('dim')}>
                {vm.query() ? `⌕ ${vm.renderedQuery()}` : `⌕ ▏${vm.placeholder()}`}
              </Text>
            }
          >
            <SearchBox
              value={vm.renderedQuery()}
              placeholder={`▏${vm.placeholder()}`}
              focused={false}
              width={vm.size.width - 4}
            />
            <PillBar compact items={vm.categoryPills()} isActive={vm.enabled()} />
          </Show>
        </Box>
        <MasterDetailPane
          width={vm.innerWidth()}
          rows={vm.availableRows()}
          minSplitWidth={84}
          minSplitRows={18}
          masterRatio={0.54}
          masterMin={44}
          masterMax={66}
          arrowFocus={false}
          focus={vm.focus}
          actions={vm.inspectorActions()}
          master={() => (
            <PaletteCommandList
              visible={vm.visible()}
              matchesLength={vm.matches().length}
              start={vm.start()}
              index={vm.index()}
              busy={props.busy}
              enabled={vm.enabled()}
              keymap={vm.keymap()}
              tr={vm.tr}
              categoryLabel={vm.categoryLabel}
              title={vm.title}
              description={vm.description}
              onActivate={vm.handleActivateFromList}
            />
          )}
          detail={detailWidth => (
            <PaletteCommandInspector
              detailWidth={detailWidth}
              availableRows={vm.availableRows()}
              compact={vm.compact()}
              categoryRows={vm.categoryRows()}
              dividerRows={vm.dividerRows()}
              hasNotice={Boolean(vm.notice())}
              busy={props.busy}
              keymap={vm.keymap()}
              selectedEntry={vm.selectedEntry()}
              inspectorActions={vm.inspectorActions()}
              focus={vm.focus}
              tr={vm.tr}
              categoryLabel={vm.categoryLabel}
              title={vm.title}
              description={vm.description}
            />
          )}
        />
      </Box>
    </Dialog>
  );
}
