import type {CosmewClient as SdkClient, DisplayMode, PromptHistoryEntry, PromptHistoryScope} from '@cosmew/sdk';
import type {JSX} from '@opentui/solid';
import type {CosmewClient} from '../../contexts/client';
import type {Completion} from '../autocomplete/main';
import type {TaskBreakdown, VisibleTask} from '../background-tasks/tasks';
import type {PasteState} from '../paste/logic';
import type {SessionUsageDisplay} from '../usage/logic';
import type {ComposerVoiceIndicatorState} from '../voice/types';
import type {ComposerFooterAction, UpdateBannerState} from './status/types';
import type {VimState} from './vim';

export type SubmitAcceptance = void | boolean;

export interface SearchState {
  query: string;
  /** Vị trí con trỏ UTF-16 bên trong `query`. */
  queryCursor: number;
  /** Vị trí trong danh sách kết quả khớp xếp mới nhất trước. */
  selected: number;
  draft: PasteState;
  scope: PromptHistoryScope;
  entries: PromptHistoryEntry[];
}

export interface ComposerOptions {
  /** Host kiểm tra cổng khởi động, định tuyến bản ghi, khởi chạy/sở hữu iterator SDK và trả về khi tiếp nhận. */
  onSubmit: (content: string) => SubmitAcceptance | Promise<SubmitAcceptance>;
  onCommand?: (command: string) => SubmitAcceptance | Promise<SubmitAcceptance>;
  /** Tùy chọn cho tới khi SDK cung cấp API ghi memory qua trung gian. Tuyệt đối không ghi tệp trong TUI. */
  onRemember?: (content: string) => SubmitAcceptance | Promise<SubmitAcceptance>;
  onShellStart?: (command: string) => string | void;
  onShellError?: (code: string) => void;
  onShellResult?: (result: Awaited<ReturnType<SdkClient['runShellCommand']>>) => void;
  onShellOutput?: NonNullable<Parameters<SdkClient['runShellCommand']>[1]>['onOutput'];
  onToggleTasks?: () => void;
  /** Esc Esc trên ô nhập rỗng: host mở danh sách rewind. Nếu không có, phím báo "Not implemented". */
  onRewind?: () => void;
  /** Ctrl+G, Ctrl+Z và Ctrl+V cần cầu nối host; nếu thiếu chúng báo "Not implemented" và không đổi gì. */
  onEditor?: () => void;
  onSuspend?: () => void;
  /** Bảng anh em đang hiển thị có thể nhường focus về bản nháp khi nhận bracketed paste. */
  onPasteFocus?: () => boolean;
  onPasteImage?: () => void;
  onReadClipboardImage?: () => Promise<Parameters<SdkClient['attachImage']>[0] | undefined>;
  onReadDroppedImages?: (text: string) => Promise<{
    images: Parameters<SdkClient['attachImage']>[0][];
    remainingText: string;
    rejected?: string;
  } | null>;
  onOpenBackgroundTasks?: (taskId?: string) => void;
  /** Ctrl+X Ctrl+S: host chuyển/ngắt turn qua SDK sendQueuedNow và xả toàn bộ hộp thư chờ. */
  onSendQueuedNow?: () => void;
  /** Ctrl+L: vẽ lại toàn bộ màn hình. */
  onRedraw?: () => void;
  /** Chân trang: nhấn Enter / ↓ trên agent đang chọn để mở bảng agents. */
  onOpenAgents?: (taskId?: string) => void;
  /** Các shell bổ sung tùy chọn thuộc host cũ; SDK backgroundTasks cung cấp số lượng chuẩn. */
  backgroundShells?: number;
  onNotice?: (message: string) => void;
  busy?: boolean;
  isActive?: boolean;
  /** Chỉ đặt sau khi đã cấp quyền thư mục; API liệt kê của SDK không tự áp cổng UI này. */
  workspaceAccess?: boolean;
  transcriptItems?: boolean;
  initialValue?: string;
  /** Ghi đè ví dụ khởi động mặc định; đặt false để tắt với các prompt tùy chỉnh. */
  startupSuggestion?: string | false;
  initialHistory?: readonly string[];
  inputWidth?: number;
  onEmptyHomeEnd?: (edge: 'start' | 'end') => void;
}

export interface ComposerController {
  readonly status: ReturnType<CosmewClient['status']>;
  readonly context: ReturnType<CosmewClient['context']>;
  readonly shortcuts: boolean;
  readonly vimMode: VimState['mode'] | undefined;
  readonly vimPending: string;
  readonly vimRange: [number, number] | undefined;
  readonly shortcutColumns: readonly (readonly string[])[];
  confirmExit: () => boolean;
  pressEof: () => boolean;
  flash: (message: string, ms?: number) => void;
  readonly pasteDeletedHint: boolean;
  readonly queued: string[];
  readonly tasks: VisibleTask[];
  readonly selectedTask: string | undefined;
  readonly agents: number;
  readonly taskBreakdown: TaskBreakdown;
  readonly backgroundShells: number;
  readonly images: ReturnType<CosmewClient['imageAttachments']>;
  readonly selectedImage: number | null;
  readonly draft: PasteState;
  setDraft: (next: PasteState, showMenu?: boolean) => void;
  readonly content: string;
  readonly history: readonly string[];
  readonly search: SearchState | null;
  readonly searchFound: PromptHistoryEntry[];
  searchSelect: (index: number) => void;
  searchMove: (step: number) => void;
  searchSetScope: (scope: PromptHistoryScope) => void;
  clearSearchQuery: () => void;
  acceptSearch: () => false | undefined;
  readonly slotNotice: string;
  readonly exitKey: 'Ctrl+C' | 'Ctrl+D' | undefined;
  readonly toast: string;
  readonly notice: string;
  readonly busy: boolean;
  readonly items: Completion[];
  readonly selected: number;
  readonly completionQuery: string;
  selectCompletion: (index: number) => void;
  moveCompletion: (delta: number) => void;
  acceptCompletionAt: (index: number) => void;
  readonly completionRunsCommand: boolean;
  readonly completionError: string;
  readonly startupSuggestion: string | undefined;
  readonly workspaceAccess: boolean;
  readonly voiceIndicator?: ComposerVoiceIndicatorState | null;
  submit: (override?: string) => Promise<void>;
  paste: (text: string) => void;
  interrupt: () => boolean;
  shutdown: () => Promise<void>;
}

export interface ComposerViewProps {
  usage?: SessionUsageDisplay;
  controller: ComposerController;
  width?: number;
  maxRows?: number;
  placeholder?: string;
  isActive?: boolean;
  /** Hiển thị các phím tắt áp dụng cho trạng thái ô nhập hiện tại. */
  showHints?: boolean;
  /** Dùng khối chân trang của chế độ toàn màn hình. */
  fullscreen?: boolean;
  /** Kiểu hiển thị thẻ trang chủ căn giữa (composer tập trung theo phong cách OpenCode/Codex). */
  heroStage?: boolean;
  /** Chế độ hiển thị hiện tại dạng thẻ trạng thái tương tác khi đủ bề rộng. */
  displayMode?: DisplayMode;
  /** Dòng hoạt động nằm ngay phía trên composer. */
  activity?: JSX.Element;
  /** Dòng cảnh báo nằm giữa đường kẻ dưới và chân trang. */
  warning?: string;
  transcriptHint?: string;
  goalChip?: {label: string; active: boolean};
  updateBanner?: UpdateBannerState | null;
  toastInTranscript?: boolean;
  onFooterAction?: (action: ComposerFooterAction) => void;
  onSandboxClick?: () => void;
  onSessionModeClick?: () => void;
  onWarningClick?: () => void;
  onUpdateClick?: () => void;
  onUpdateDismiss?: () => void;
}

export interface ComposerProps extends Omit<ComposerOptions, 'inputWidth'> {
  width?: number;
  maxRows?: number;
  placeholder?: string;
}
