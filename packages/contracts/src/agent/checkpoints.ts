import type {Message} from '../models/messages';
import type {LessonLearnedEvent} from './lessons';

export type RewindScope = 'conversation' | 'code' | 'both' | 'summarize';
export interface CheckpointView {
  id: string;
  sessionId: string;
  createdAt: string;
  conversationIndex: number;
  prompt: string;
  promptId: string;
  text: string;
  fileChanges: {path: string; additions: number; deletions: number}[];
  files: number;
  restorable: boolean;
}
/** Nội dung riêng tư chỉ đi qua các port host/store/tool được tiêm vào, không bao giờ qua SDK view hay kết quả tool. */
export interface CheckpointFile {
  path: string;
  /** Thư mục làm việc chuẩn hóa đã cấp quyền cho bản patch gốc. */
  root?: string;
  /** Vắng mặt đối với tệp bí mật. Giá trị null biểu thị đường dẫn trước đó không tồn tại. */
  before?: string | null;
  unrestorable?: 'secret-file';
  beforeMode: number;
  afterHash: string | null;
  afterMode: number | null;
  additions: number;
  deletions: number;
}
export interface CheckpointRecord extends CheckpointView {
  workspace: string;
  messages: Message[];
  changes: CheckpointFile[];
}
export interface RewindOutcome {
  checkpointId: string;
  scope: RewindScope;
  restored: boolean;
  sessionId?: string;
  code?: string;
  message?: string;
  strategy?: 'model' | 'excerpt';
  fallback?: boolean;
}

/** Metadata cho hộp thoại xác nhận. Nội dung snapshot luôn giữ lại ở backend. */
export interface UndoPreview {
  checkpointId: string;
  files: string[];
  canRestoreFiles: boolean;
}

export interface UndoInput {
  /** Gắn xác nhận với turn đang hiển thị. Bỏ trống khi gọi trực tiếp một bước. */
  checkpointId?: string;
  scope?: 'both' | 'conversation';
}

export interface UndoRedoOutcome {
  restored: boolean;
  sessionId?: string;
  /** Nội dung đã redact của tin nhắn người dùng vừa hoàn tác. */
  draft?: string;
  learnedLesson?: LessonLearnedEvent;
  code?: string;
  message?: string;
}
