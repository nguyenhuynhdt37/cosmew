import type {UiThemeToken} from '../tokens/theme-types';
export interface PickerItem {
  id: string;
  label: string;
  labelTone?: UiThemeToken;
  description?: string;
  descriptionTone?: UiThemeToken;
  keywords?: string;
  group?: string;
  disabled?: boolean;
  /** Làm mờ về mặt hiển thị (vd model của provider chưa kết nối) nhưng vẫn chọn được. */
  dim?: boolean;
  current?: boolean;
}
export interface ListPickerProps<T extends PickerItem = PickerItem> {
  items: readonly T[];
  onSelect(item: T): void;
  onCancel?: () => void;
  visibleRows?: number;
  isActive?: boolean;
  placeholder?: string;
  filterable?: boolean;
  onTextKey?: (input: string, query: string, item: T | undefined) => boolean;
  /** Vẽ hộp tìm kiếm có viền ngay cả trước khi gõ (mặc định: danh sách dài hơn tám hàng). */
  showSearch?: boolean;
  initialQuery?: string;
  onQueryChange?: (query: string) => void;
  cursor?: number;
  initialCursor?: number;
  onCursorChange?: (index: number) => void;
  onHighlight?: (item: T) => void;
  numbered?: boolean;
  hint?: string | false;
  /** Tiêu đề nhóm vẽ dưới hộp tìm kiếm (`demo2` trong `/resume`). */
  heading?: string;
  /** Văn bản hiển thị thay cho `No matches` khi hoàn toàn không có mục nào. */
  empty?: string;
  /** Cài đặt: `/` bắt đầu tìm kiếm; phím Space đổi giá trị đang nổi bật khi ngoài chế độ tìm. */
  settingsKeys?: boolean;
  /** Cài đặt: ←/→ chuyển trực tiếp giá trị tại chỗ của hàng đang chọn mà không đổi trang. */
  onStep?: (item: T, delta: 1 | -1) => void;
  /** Giá trị là một phần của mỗi hàng (vd ON/OFF trong cài đặt). Giữ hiển thị khi bề rộng hẹp. */
  keepDescriptions?: boolean;
  /** Vẽ tiêu đề nhóm như các phân mục: tiêu đề màu nhấn, dòng trống giữa các nhóm, hàng thụt lề. */
  sectionGroups?: boolean;
}
