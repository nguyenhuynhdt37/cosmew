/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {useBindingLabel} from '../../../contexts/keymap';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {KeyHint} from '../../../ui/input/key-hint';
import {Box, Text} from '../../../ui/primitives/primitives';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {formatVoiceDuration} from '../logic';
import type {ComposerVoiceIndicatorState} from '../types';

export interface VoiceIndicatorProps {
  state: ComposerVoiceIndicatorState | null | undefined;
  width: number;
}

function compactModelLabel(modelLabel?: string): string {
  if (!modelLabel) return '';
  const slash = modelLabel.lastIndexOf('/');
  const tail = slash >= 0 ? modelLabel.slice(slash + 1) : modelLabel;
  return tail.length > 26 ? `${tail.slice(0, 25)}…` : tail;
}

export function VoiceIndicator(props: VoiceIndicatorProps) {
  const tr = useTranslateText();
  const theme = useTheme();
  const ui = useUiTheme();
  const toggleKey = useBindingLabel('Chat', 'voice:pushToTalk');
  const primaryToggleKey = () => toggleKey().split('/')[0]?.trim() || 'F5';

  return (
    <Show when={props.state}>
      {state => {
        const isListening = () => state().phase === 'listening';
        const isTranscribing = () => state().phase === 'transcribing';
        const pulseDot = () => (Math.floor(state().elapsedMs / 500) % 2 === 0 ? '●' : '◉');
        const badgeColor = () => (isListening() ? ui.color('error') : theme.color('warning'));
        const badgeText = () => {
          const cur = state();
          if (cur.phase === 'warmup') return tr(' ◌ HOLD SPACE ', ' ◌ GIỮ SPACE ');
          if (cur.phase === 'transcribing') {
            return (cur.committedSegments ?? 0) > 0
              ? tr(' ◌ FINALIZING ', ' ◌ CHỐT ĐUÔI ')
              : tr(' ◌ TRANSCRIBING ', ' ◌ ĐANG DỊCH ');
          }
          return cur.liveStreaming ? ` ${pulseDot()} LIVE MIC ` : ` ${pulseDot()} REC `;
        };
        const modelTag = () => {
          const cur = state();
          const lang = cur.language === 'auto' ? 'auto' : cur.language;
          const model = compactModelLabel(cur.modelLabel);
          return model ? `${lang} · ${model}` : lang;
        };
        const showRightHints = () => props.width >= 66;

        return (
          <Box
            width={props.width}
            height={1}
            flexDirection="row"
            justifyContent="space-between"
            flexShrink={0}
            minWidth={0}
          >
            <Box flexDirection="row" flexWrap="no-wrap" overflow="hidden" flexShrink={1} minWidth={0}>
              <Text flexShrink={0} inverse bold color={badgeColor()}>
                {badgeText()}
              </Text>
              <Show when={isListening()}>
                <Text flexShrink={0} bold color={theme.color('foreground')}>
                  {`  ${formatVoiceDuration(state().elapsedMs)}  `}
                </Text>
                <Text flexShrink={0} color={state().speaking ? ui.color('error') : theme.color('accent')}>
                  {state().waveform}
                </Text>
                <Show
                  when={(state().inFlightSegments ?? 0) > 0}
                  fallback={
                    <Show when={(state().committedSegments ?? 0) > 0}>
                      <Text flexShrink={0} color={ui.color('success')}>
                        {tr(`  ✓ ${state().committedSegments}`, `  ✓ ${state().committedSegments} đoạn`)}
                      </Text>
                    </Show>
                  }
                >
                  <Text flexShrink={0} color={theme.color('warning')}>
                    {tr('  ⟳ streaming…', '  ⟳ đang chuyển chữ…')}
                  </Text>
                </Show>
              </Show>
              <Show when={isTranscribing()}>
                <Text flexShrink={0} color={theme.color('warning')}>
                  {tr('  Converting speech to text…', '  Đang chuyển giọng nói thành chữ…')}
                </Text>
              </Show>
              <Show when={props.width >= 54}>
                <Text flexShrink={1} wrap="truncate-end" color={ui.color('dim')}>
                  {`  [${modelTag()}]`}
                </Text>
              </Show>
            </Box>
            <Show when={showRightHints()}>
              <Box flexDirection="row" flexWrap="no-wrap" flexShrink={0} marginLeft={2}>
                <Show when={isListening()}>
                  <Text flexShrink={0} color={ui.color('dim')}>
                    <KeyHint keys={`${primaryToggleKey()}/Enter`} label={tr('stop', 'dừng')} />
                    {' · '}
                  </Text>
                </Show>
                <Text flexShrink={0} color={ui.color('dim')}>
                  <KeyHint keys="Esc" label={tr('cancel', 'hủy')} />
                </Text>
              </Box>
            </Show>
          </Box>
        );
      }}
    </Show>
  );
}
