import type {JSX} from '@opentui/solid';
import type {TranscriptItem as Item} from './model';
import type {TranscriptTailSource} from './use-transcript';

export interface TranscriptProps {
  items: readonly Item[];
  width?: number;
  isActive?: boolean;
  liveItems?: number;
  /** Thay đổi khi đổi session/đặt lại; Static chỉ cho phép nối thêm. */
  historyKey?: string;
  focusedId?: string;
  onFocusChange?: (id: string) => void;
  expandedByItem?: ReadonlyMap<string, ReadonlySet<string>>;
  animate?: boolean;
  /** Kiểm tra lịch sử có giới hạn tường minh: 0 = trang mới nhất, tắt Static. */
  historyOffset?: number;
  /**
   * Render mọi mục truyền vào trong cây trực tiếp. IntegratedShell sở hữu bản ghi Static duy nhất
   * và chỉ truyền các mục trực tiếp vào đây, nên nhánh này không được lưu trữ chúng.
   */
  bounded?: boolean;
  liveRows?: number;
  showSpinner?: boolean;
  tailStream?: TranscriptTailSource;
  /** Bản ghi chi tiết Ctrl+O (xem `useDetailedTranscript`). */
  detailed?: boolean;
  /** Tùy chọn `verbose` của người dùng: mở rộng đầu ra tool ở chế độ thường nhưng vẫn giữ khung soạn thảo hiển thị. */
  verbose?: boolean;
  showTurnDuration?: boolean;
  showAll?: boolean;
  /** Lịch sử ảo sở hữu cửa sổ riêng và tắt cửa sổ show-all kiểu cũ (B4/B7). */
  virtualScroll?: boolean;
  searchMatch?: {id: string; start: number; end: number; text: string};
  searchQuery?: string;
  model?: string;
  formatTime?: (ms: number) => string;
}

export interface TranscriptItemProps {
  item: Item;
  width?: number;
  focusedId?: string;
  expandedIds?: ReadonlySet<string>;
  animate?: boolean;
  /** Ghi đè phần đuôi streaming bằng ngân sách dòng trực tiếp của host. */
  liveRows?: number;
  showSpinner?: boolean;
  tailStream?: TranscriptTailSource;
  /** Ctrl+O: mọi tool dạng `⏺ Bash(cmd)` kèm đủ kết quả, mở sẵn reasoning và tiêu đề `<time> <model>` cho từng câu trả lời. */
  detailed?: boolean;
  verbose?: boolean;
  showTurnDuration?: boolean;
  /** Tên model cho tiêu đề chi tiết khi bản thân mục không mang tên model. */
  searchMatch?: {id: string; start: number; end: number; text: string};
  searchQuery?: string;
  model?: string;
  /** Hàm định dạng đồng hồ cho `done 11:00 PM` và tiêu đề chi tiết; có thể tiêm vào khi test. */
  formatTime?: (ms: number) => string;
}

export interface TranscriptViewportProps extends TranscriptProps {
  rows?: number;
  activityKeys?: boolean;
  children?: JSX.Element;
  trailing?: JSX.Element;
  onExitDetailed?: () => void;
  onOpenEditor?: () => void;
  onDumpScrollback?: () => void;
  editorName?: string;
  inline?: boolean;
  onActivityFocus?: (id: string | undefined) => void;
  onScrollBack?: (rows: number) => void;
  onScrollInput?: () => void;
  footerPrefix?: JSX.Element;
  viewerStatus?: string;
  working?: boolean;
  dialogWaiting?: boolean;
}
