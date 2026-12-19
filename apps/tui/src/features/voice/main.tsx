/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {useVoiceDialog} from './hooks/use-voice-dialog';
import type {VoiceDialogProps} from './types';
import {VoiceSubViewRouter} from './views/voice-subviews';
import {VoiceTabsView} from './views/voice-tabs-view';

export {VOICE_STUDIO_TABS, type ComposerVoiceIndicatorState, type VoiceDialogProps, type VoiceStudioTab} from './types';
export {
  formatVoiceConfigValue,
  formatVoiceStatusNotice,
  insertTranscribedText,
  shouldAutoSubmitDictation,
} from './logic';
export {useVoiceDictation} from './use-voice-dictation';
export {VoiceIndicator} from './views/voice-indicator';

/**
 * Voice Studio toàn viewport tái sử dụng bộ primitives dùng chung của MCP, Plugins và Skills:
 * `OpenDialogSelect` + `OpenDialogTabs` (`searchInTitle`, `detailLines`, `spaceMode`), Action Sub-menu,
 * `OpenDialogPrompt` và `OpenDialogConfirm`.
 */
export function VoiceDialog(props: VoiceDialogProps) {
  const controller = useVoiceDialog(props);

  return (
    <Show
      when={controller.subView()}
      keyed
      fallback={<VoiceTabsView controller={controller} embedded={props.embedded} />}
    >
      {sub => <VoiceSubViewRouter subView={sub} controller={controller} embedded={props.embedded} />}
    </Show>
  );
}
