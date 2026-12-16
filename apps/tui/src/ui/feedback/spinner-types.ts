export interface SpinnerProps {
  /** Ghi đè động từ tạo từ seed (ví dụ bước kế hoạch đang chạy). */
  verb?: string;
  /** Chọn động từ và gợi ý; mặc định lấy `startedAt`. */
  seed?: string | number;
  startedAt?: number;
  elapsedMs?: number;
  /** Đồng hồ hoạt ảnh dùng chung của shell trong khi transcript đang streaming. */
  animationTime?: () => number;
  /** Số token đầu ra thực từ SDK; bỏ qua khi chưa rõ. */
  tokens?: number;
  /** Nhãn mức độ suy luận; chỉ hiển thị dạng `thinking with <effort> effort` khi `thinking` là true. */
  effort?: string;
  thinking?: boolean;
  /** Hiển thị gợi ý cạnh hoạt động khi cả hai vừa trên một hàng. */
  tip?: string;
  /** Nhãn chờ tĩnh hiển thị cùng ký hiệu tạm dừng thay vì spinner động. */
  waitingLabel?: string;
  width?: number;
  animate?: boolean;
}
