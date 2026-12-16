/** @jsxImportSource @opentui/solid */
import {createEffect, createSignal, onCleanup, Show} from 'solid-js';
import {Box, Text} from '../primitives/primitives';
import {useTheme} from '../../contexts/theme';
import {
  COSMEW_MASCOT_COLOR,
  COSMEW_MASCOT_FRAME_MS,
  COSMEW_MASCOT_FRAMES,
  cosmewMascotWidth,
  renderCosmewMascot,
} from '../../theme/cosmew-mascot';

/** Biểu trưng dùng chung khớp logo mèo SVG web với prompt `❯_` khoét giữa; chế độ giảm chuyển động đóng băng hoạt ảnh. */
export function CosmewMascot(props: {width?: number; animate?: boolean; animationTime?: number}) {
  const theme = useTheme();
  const startedAt = Date.now();
  const [frame, setFrame] = createSignal(0);
  const moving = () => props.animate !== false && theme.animate;
  createEffect(() => {
    if (!moving()) return;
    const time = props.animationTime;
    if (time !== undefined) {
      setFrame(Math.floor(Math.max(0, time - startedAt) / COSMEW_MASCOT_FRAME_MS) % COSMEW_MASCOT_FRAMES.length);
      return;
    }
    const timer = setInterval(
      () => setFrame(value => (value + 1) % COSMEW_MASCOT_FRAMES.length),
      COSMEW_MASCOT_FRAME_MS,
    );
    onCleanup(() => clearInterval(timer));
  });
  const rows = () =>
    renderCosmewMascot({frame: frame(), width: cosmewMascotWidth(props.width ?? 80), reducedMotion: !moving()});
  const accent = () => theme.color(COSMEW_MASCOT_COLOR);
  const cutoutFg = () => theme.color('background');

  return (
    <Show when={theme.colors && rows().length === 4} fallback={<Text color={accent()}>{rows().join('\n')}</Text>}>
      <Box flexDirection="column" flexShrink={0}>
        <Text color={accent()}>{rows()[0]!}</Text>
        <Text color={accent()}>{rows()[1]!}</Text>
        <Text>
          <Text color={accent()}>{rows()[2]!.slice(0, 2)}</Text>
          <Text bold color={cutoutFg()} backgroundColor={accent()}>
            {rows()[2]!.slice(2, 7)}
          </Text>
          <Text color={accent()}>{rows()[2]!.slice(7)}</Text>
        </Text>
        <Text color={accent()}>{rows()[3]!}</Text>
      </Box>
    </Show>
  );
}
