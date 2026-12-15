/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {JSX} from '@opentui/solid';
import {ClickableFooterBar, type FooterActionItem} from './action-bar';
import {DialogFrame, useDialogFullScreen} from '../dialog/dialog-layout';
import {Panel} from './panel';
import {Box} from '../primitives/primitives';
import {
  StudioEmptyState,
  StudioOverview,
  StudioTabs,
  type StudioOverviewSegment,
  type StudioTabItem,
} from './studio-chrome';
import {TextLine} from '../primitives/text-line';
import {useUiTheme} from '../tokens/ui-theme';

export interface ListDetailStudioTabs<T extends string = string> {
  items: readonly StudioTabItem<T>[];
  selected: T;
  onSelect: (tab: T) => void;
  hint?: string;
  isActive?: boolean;
  showHint?: boolean;
  /** Cycle tabs with Tab / Shift+Tab while true (see `StudioTabs.cycleKeys`). */
  cycleKeys?: boolean;
}

export interface ListDetailStudioProps<T extends string = string> {
  title: string;
  /** Terminal width the panel is drawn at. */
  width: number;
  /** Width of the tab bar / summary strip. Defaults to `width`. */
  chromeWidth?: number;
  onClose: () => void;
  focused?: boolean;
  /** Use the measured DialogFrame for studios with a scrolling DialogBody. */
  frame?: 'panel' | 'dialog';

  tabs?: ListDetailStudioTabs<T>;
  /** Summary strip under the tabs. Replaced by `empty` when that is set. */
  overview?: {total: string; segments?: readonly StudioOverviewSegment[]};
  /** Shown instead of the summary strip while the studio has nothing to list. */
  empty?: {intro: string};
  /** Extra content above the pane, such as breadcrumbs or a filter summary. */
  intro?: JSX.Element;

  footer: readonly FooterActionItem[];
  footerActive?: boolean;
  wrapFooter?: boolean;
  /** One-line status or error. */
  message?: string;
  messageTone?: 'warning' | 'error';
  /** By default the message is pinned with the footer. */
  messagePlacement?: 'body' | 'footer';

  /** The `MasterDetailPane` (plus anything that belongs under it); the chrome above and below is drawn here. */
  children: JSX.Element;
}

/**
 * Shared studio chrome for list/detail screens. Features supply their pane, data, and callbacks.
 */
export function ListDetailStudio<T extends string = string>(props: ListDetailStudioProps<T>): JSX.Element {
  const ui = useUiTheme();
  const fullScreen = useDialogFullScreen();
  const chromeWidth = () => props.chromeWidth ?? props.width;
  const renderMessage = () => (
    <Show when={props.message}>
      {msg => <TextLine color={ui.color(props.messageTone ?? 'warning')}>{msg()}</TextLine>}
    </Show>
  );
  const renderBodyMessage = () => <Show when={props.messagePlacement === 'body'}>{renderMessage()}</Show>;
  const renderFooter = () => (
    <Box flexDirection="column" minWidth={0}>
      <Show when={props.messagePlacement !== 'body'}>{renderMessage()}</Show>
      <ClickableFooterBar wrap={props.wrapFooter ?? true} items={props.footer} isActive={props.footerActive} />
    </Box>
  );
  const renderChrome = () => (
    <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
      <Show when={props.tabs}>
        {tabs => (
          <StudioTabs
            tabs={tabs().items}
            selected={tabs().selected}
            onSelect={tabs().onSelect}
            width={chromeWidth()}
            hint={tabs().hint}
            isActive={tabs().isActive}
            showHint={tabs().showHint}
            cycleKeys={tabs().cycleKeys}
          />
        )}
      </Show>
      <Show
        when={props.empty}
        fallback={
          <Show when={props.overview}>
            {overview => (
              <StudioOverview total={overview().total} segments={overview().segments} width={chromeWidth()} />
            )}
          </Show>
        }
      >
        {empty => <StudioEmptyState intro={empty().intro} width={chromeWidth()} />}
      </Show>
      {props.intro}
    </Box>
  );
  return (
    <Show
      when={props.frame === 'dialog'}
      fallback={
        <Panel
          title={props.title}
          width={props.width}
          focused={props.focused}
          onClose={props.onClose}
          footer={renderFooter()}
        >
          <Box
            flexDirection="column"
            width="100%"
            minWidth={0}
            flexGrow={fullScreen() ? 1 : undefined}
            minHeight={fullScreen() ? 0 : undefined}
          >
            {renderChrome()}
            {props.children}
          </Box>
          {renderBodyMessage()}
        </Panel>
      }
    >
      <DialogFrame
        width={props.width}
        header={{title: props.title}}
        onClose={props.onClose}
        subject={renderChrome()}
        body={props.children}
        options={renderBodyMessage()}
        footer={renderFooter()}
      />
    </Show>
  );
}
