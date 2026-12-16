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
  /** Chuyển vòng tab bằng Tab / Shift+Tab khi true (xem `StudioTabs.cycleKeys`). */
  cycleKeys?: boolean;
}

export interface ListDetailStudioProps<T extends string = string> {
  title: string;
  /** Độ rộng terminal dùng để vẽ bảng. */
  width: number;
  /** Độ rộng thanh tab / dải tóm tắt. Mặc định bằng `width`. */
  chromeWidth?: number;
  onClose: () => void;
  focused?: boolean;
  /** Dùng DialogFrame có đo đạc cho các studio có DialogBody cuộn được. */
  frame?: 'panel' | 'dialog';

  tabs?: ListDetailStudioTabs<T>;
  /** Dải tóm tắt dưới các tab. Được thay bằng `empty` khi prop đó được đặt. */
  overview?: {total: string; segments?: readonly StudioOverviewSegment[]};
  /** Hiển thị thay cho dải tóm tắt khi studio không có mục nào để liệt kê. */
  empty?: {intro: string};
  /** Nội dung phụ phía trên khung, như breadcrumb hoặc tóm tắt bộ lọc. */
  intro?: JSX.Element;

  footer: readonly FooterActionItem[];
  footerActive?: boolean;
  wrapFooter?: boolean;
  /** Trạng thái hoặc lỗi một dòng. */
  message?: string;
  messageTone?: 'warning' | 'error';
  /** Mặc định thông báo được ghim cùng footer. */
  messagePlacement?: 'body' | 'footer';

  /** `MasterDetailPane` (cộng mọi thứ thuộc bên dưới nó); phần khung trên và dưới được vẽ tại đây. */
  children: JSX.Element;
}

/**
 * Khung studio dùng chung cho màn hình danh sách/chi tiết. Tính năng tự cung cấp khung, dữ liệu và callback.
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
