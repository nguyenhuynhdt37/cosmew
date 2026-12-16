export type ThemeLayout = 'side' | 'stacked' | 'compact';

/** Danh sách đặt cạnh khung xem trước trên terminal rộng, bên dưới ở cỡ trung, và mẫu ngắn trên màn nhỏ. */
export function themeLayout(width: number, rows: number | undefined): ThemeLayout {
  const tall = rows === undefined || rows >= 19;
  if (width < 46 || !tall) return 'compact';
  return width >= 70 ? 'side' : 'stacked';
}

/** Độ rộng danh sách theme ở bố cục chia ngang; khung xem trước chiếm phần còn lại. */
export function sideListWidth(width: number): number {
  return Math.max(22, Math.min(30, Math.floor(width * 0.34)));
}

/** Các tab bộ chọn: một theme cho mọi nền, hoặc khe ngày (sáng) / đêm (tối) của Sync with system. */
export type ThemeTab = 'single' | 'day' | 'night';
const TABS: readonly ThemeTab[] = ['single', 'day', 'night'];

export function stepTab(tab: ThemeTab, step: 1 | -1): ThemeTab {
  return TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length]!;
}

/** Giao diện đang đồng bộ sẽ mở đúng khe đang hiển thị hiện tại. */
export function initialTab(syncWithSystem: boolean, systemDark: boolean): ThemeTab {
  if (!syncWithSystem) return 'single';
  return systemDark ? 'night' : 'day';
}

export function slotMode(tab: Exclude<ThemeTab, 'single'>): 'light' | 'dark' {
  return tab === 'day' ? 'light' : 'dark';
}

/** Nhãn chân trang cho phím tắt: tổ hợp đầu tiên viết hoa; rỗng nếu người dùng đã gỡ gán. */
export function firstChordLabel(label: string): string {
  const first = label.split('/')[0]?.trim() ?? '';
  if (!first || first === 'unbound') return '';
  return first[0]!.toUpperCase() + first.slice(1);
}
