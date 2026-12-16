/** @jsxImportSource @opentui/solid */
import {KeyHint} from '../../../ui/input/key-hint';
import {Box} from '../../../ui/primitives/primitives';
import {safeText, TextLine} from '../../../ui/primitives/text-line';

/** Biên nhận tool có trạng thái mở rộng do host điều khiển. */
export function Truncate(props: {text: string; maxLines: number; expanded?: boolean; width?: number}) {
  const lines = () => safeText(props.text).split('\n');
  const limit = () => Math.max(1, props.maxLines);
  return (
    <Box flexDirection="column" minWidth={0}>
      <TextLine width={props.width}>{(props.expanded ? lines() : lines().slice(0, limit())).join('\n')}</TextLine>
      {lines().length > limit() ? (
        <KeyHint keys="Ctrl+O" label={props.expanded ? 'collapse' : `expand · +${lines().length - limit()} lines`} />
      ) : null}
    </Box>
  );
}
