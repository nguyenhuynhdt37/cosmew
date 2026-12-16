/** @jsxImportSource @opentui/solid */
import {createEffect, createMemo, createRenderEffect, createSignal, onCleanup} from 'solid-js';
import {parseColor, StyledText, type TextChunk} from '@opentui/core';
import {Box, Text} from '../primitives/primitives';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {safeText, stringCells} from '../primitives/text-line';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useUiTheme} from '../tokens/ui-theme';
import {SPINNER_FRAMES, turnVerb, SPINNER_DETAIL_AFTER_SECONDS, formatElapsed, spinnerTokens} from './spinner-logic';
export {
  FUTRYN_VERBS,
  SPINNER_DETAIL_AFTER_SECONDS,
  SPINNER_FRAMES,
  SPINNER_TIPS,
  TURN_VERBS,
  formatElapsed,
  spinnerTip,
  spinnerTokens,
  turnVerb,
} from './spinner-logic';
export type {SpinnerProps} from './spinner-types';
import type {SpinnerProps} from './spinner-types';
export function Spinner(props: SpinnerProps) {
  const theme = useTheme();
  const tr = useTranslateText();
  const ui = useUiTheme();
  const terminal = useTerminalSize();
  const start = props.startedAt ?? Date.now();
  const [now, setNow] = createSignal(Date.now());
  const waiting = createMemo(() => {
    if (props.waitingLabel === undefined) return '';
    return safeText(props.waitingLabel).replace(/\s+/g, ' ').trim();
  });
  const moving = () => !waiting() && props.animate !== false && theme.animate;
  createEffect(() => {
    if (props.elapsedMs !== undefined || props.animationTime) return;
    const timer = setInterval(() => setNow(Date.now()), moving() ? 125 : 1000);
    onCleanup(() => clearInterval(timer));
  });
  const elapsed = () => Math.max(0, props.elapsedMs ?? (props.animationTime?.() ?? now()) - (props.startedAt ?? start));
  const elapsedSeconds = createMemo(() => Math.floor(elapsed() / 1000));
  const showDetail = createMemo(() => elapsedSeconds() >= SPINNER_DETAIL_AFTER_SECONDS);

  const label = createMemo(
    () => `${safeText(props.verb ?? tr(turnVerb(props.seed ?? props.startedAt ?? start).present, 'Đang làm việc'))}…`,
  );
  const width = () => Math.max(1, Math.floor(props.width ?? terminal().columns));
  const tokens = createMemo(() => spinnerTokens(props.tokens));
  const rawTip = createMemo(() => {
    if (!props.tip) return '';
    const cleaned = safeText(props.tip).replace(/\s+/g, ' ').trim();
    return cleaned ? ` · ${tr('Tip', 'Mẹo')}: ${cleaned}` : '';
  });
  const headText = createMemo(() => (waiting() ? `⏸ ${waiting()}` : `✻ ${label()}`));
  const baseDetail = createMemo(() => (showDetail() ? ` (${formatElapsed(elapsedSeconds() * 1000)}${tokens()})` : ''));
  const baseActivityCells = createMemo(() => stringCells(`${headText()}${baseDetail()}`));
  const effortText = createMemo(() => (props.effort ? safeText(props.effort).replace(/\s+/g, ' ').trim() : ''));
  const hasEffort = createMemo(() => !waiting() && showDetail() && Boolean(props.thinking && effortText()));
  const shortEffort = createMemo(() => (hasEffort() ? tr(`${effortText()} effort`, `mức ${effortText()}`) : ''));
  const fullEffort = createMemo(() =>
    hasEffort() ? tr(`thinking with ${effortText()} effort`, `suy luận ở mức ${effortText()}`) : '',
  );
  const shortActivityCells = createMemo(() =>
    hasEffort() ? baseActivityCells() + 3 + stringCells(shortEffort()) : baseActivityCells(),
  );
  const fullActivityCells = createMemo(() =>
    hasEffort() ? baseActivityCells() + 3 + stringCells(fullEffort()) : baseActivityCells(),
  );

  // Cấp phát độ rộng vùng hoạt động linh hoạt theo độ dài nội dung tự nhiên để token và
  // chi tiết suy luận không bị cắt sớm trên terminal rộng; chỉ ẩn hoặc
  // cắt bớt gợi ý khi khoảng trống sau hoạt động giảm xuống dưới 18 cột.
  const MIN_TIP_COLUMNS = 18;
  const MIN_TERMINAL_WIDTH_FOR_TIP = 60;
  const layout = createMemo(() => {
    const total = width();
    const message = rawTip();
    const tipCells = stringCells(message);
    const base = baseActivityCells();
    const shortNeed = shortActivityCells();
    const fullNeed = fullActivityCells();
    const canShowTip = Boolean(message) && total >= MIN_TERMINAL_WIDTH_FOR_TIP;

    if (canShowTip) {
      if (total - tipCells >= fullNeed) {
        return {activityWidth: total - tipCells, tip: message, effort: fullEffort()};
      }
      if (hasEffort() && total - tipCells >= shortNeed) {
        return {activityWidth: total - tipCells, tip: message, effort: shortEffort()};
      }
      if (total - fullNeed >= MIN_TIP_COLUMNS) {
        return {activityWidth: fullNeed, tip: message, effort: fullEffort()};
      }
      if (hasEffort() && total - shortNeed >= MIN_TIP_COLUMNS) {
        return {activityWidth: shortNeed, tip: message, effort: shortEffort()};
      }
      if (!hasEffort() && total - base >= MIN_TIP_COLUMNS) {
        return {
          activityWidth: Math.min(total - MIN_TIP_COLUMNS, Math.max(base, total - tipCells)),
          tip: message,
          effort: '',
        };
      }
    }

    const effort = !hasEffort() ? '' : total >= fullNeed ? fullEffort() : total >= shortNeed ? shortEffort() : '';
    return {activityWidth: total, tip: '', effort};
  });

  const tipWidth = () => Math.max(0, width() - layout().activityWidth);
  const paintLabel = () => {
    const ms = elapsed();
    const segment = (text: string, color?: string): TextChunk => ({
      __isChunk: true,
      text,
      fg: color ? parseColor(color) : undefined,
    });
    const waitText = waiting();
    const glyph = waitText ? '⏸' : moving() ? SPINNER_FRAMES[Math.floor(ms / 125) % SPINNER_FRAMES.length] : '✻';
    const leadText = waitText ? `${glyph} ${waitText}` : `${glyph} ${label()}`;
    const leadColor = ui.color(waitText ? 'warning' : props.thinking ? 'thinking' : 'rule');
    const chunks = [segment(leadText, leadColor)];
    if (Math.floor(ms / 1000) >= SPINNER_DETAIL_AFTER_SECONDS) {
      const dim = ui.color('dim');
      chunks.push(segment(` (${formatElapsed(ms)}${tokens()}`, dim));
      const effort = layout().effort;
      if (effort) chunks.push(segment(' · ', dim), segment(effort, ui.color('thinking')));
      chunks.push(segment(')', dim));
    }
    return new StyledText(chunks);
  };
  return (
    <Box width={width()} minWidth={0} flexShrink={0}>
      <text
        width={layout().activityWidth}
        height={1}
        flexShrink={0}
        wrapMode="none"
        truncate
        ref={node => {
          // Setter nội dung JSX của OpenTUI ép về chuỗi. Setter gốc
          // nhận các span có kiểu và giữ nhịp tick này trong một effect duy nhất.
          createRenderEffect(() => {
            node.content = paintLabel();
          });
        }}
      />
      {layout().tip && tipWidth() > 0 ? (
        <Text width={tipWidth()} wrap="truncate-end" color={ui.color('dim')}>
          {layout().tip}
        </Text>
      ) : null}
    </Box>
  );
}
