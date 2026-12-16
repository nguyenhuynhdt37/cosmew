/** @jsxImportSource @opentui/solid */
import {Box, Text} from '../primitives/primitives';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useUiTheme} from '../tokens/ui-theme';
import {safeText} from '../primitives/text-line';
export interface SearchBoxProps {
  /** Văn bản đã gõ tới hiện tại; khi rỗng sẽ hiện chữ giữ chỗ mờ. */
  value?: string;
  /** Hiển thị sau `⌕ ` khi rỗng (`Search…`, `Search settings…`, `Filter history…`). */
  placeholder?: string;
  /** Tổng độ rộng khung hộp; mặc định bằng độ rộng terminal trừ 2 cột thụt lề hai bên. */
  width?: number;
  /** Hiển thị dấu nháy (hộp này giữ quyền bàn phím). */
  focused?: boolean;
  /** Dùng đường viền dịu hơn khi hộp tìm kiếm không hoạt động. */
  mutedBorder?: boolean;
  /** Xử lý nhấp chuột trên hộp tìm kiếm. */
  onClick?: () => void;
}
/** Hộp tìm kiếm `⌕` có viền của các bảng lệnh (spec 7): khung bo góc theo màu vùng chọn. */
export function SearchBox(props: SearchBoxProps) {
  const {color} = useTheme();
  const ui = useUiTheme();
  const size = useTerminalSize();
  const clean = () => safeText(props.value ?? '').replace(/\n/g, ' ');
  return (
    <Box
      borderStyle="round"
      borderColor={props.mutedBorder ? ui.color('dim') : ui.color('selected')}
      width={Math.max(6, props.width ?? size().columns - 4)}
      paddingX={1}
      minWidth={0}
      onMouseDown={() => props.onClick?.()}
    >
      <Text color={color('foregroundMuted')}>{'⌕ '}</Text>
      {clean() ? (
        <Text>
          {clean()}
          {props.focused !== false ? '▏' : ''}
        </Text>
      ) : (
        <Text color={color('foregroundMuted')}>{safeText(props.placeholder ?? 'Search…')}</Text>
      )}
    </Box>
  );
}
