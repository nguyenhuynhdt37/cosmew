import type {Accessor} from 'solid-js';
import type {ToolResult, WorkspaceDiffBase, WorkspaceDiffReport} from '@cosmew/sdk';
import type {DiffLayer} from './logic';
import type {DiffCopyHandler} from './copy';

export interface ToolDiffProps {
  result?: ToolResult;
  expanded?: boolean;
  width?: number;
  /** Số dòng hiển thị của tệp thay đổi trước `… +N lines` (tệp mới xem trước 10 dòng, giống bản tham chiếu). */
  maxLines?: number;
}

export interface DiffControllerActions {
  copyCurrent: () => void;
  hasFile: Accessor<boolean>;
  resetSelection: () => void;
}

export interface DiffProps {
  report: WorkspaceDiffReport;
  width?: number;
  maxLines?: number;
  listRows?: number;
  sideBySide?: boolean;
  isActive?: boolean;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  layer?: DiffLayer;
  onLayerChange?: (layer: DiffLayer) => void;
  showHeader?: boolean;
  showFooter?: boolean;
  onRefresh?: () => void;
  onCopy?: (text: string) => void;
  onActions?: (actions: DiffControllerActions | undefined) => void;
}

export interface DiffDialogProps {
  width: number;
  onClose?: () => void;
  onNotice?: (text: string) => void;
  initialBase?: WorkspaceDiffBase;
  onCopy?: DiffCopyHandler;
}

export interface DiffSidePanelProps {
  report: WorkspaceDiffReport;
  width?: number;
  height?: number;
  isActive?: boolean;
  /** Phím hộp thoại chỉ chạy khi chủ động focus; phím bảng thay đổi hoạt động song song cạnh composer. */
  focused?: boolean;
  onClose?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
  onNotice?: (message: string) => void;
  onChangeBase?: (base: WorkspaceDiffBase) => void;
  onCopy?: DiffCopyHandler;
}
