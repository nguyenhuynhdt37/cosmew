/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {useOverlay} from '../../contexts/overlay';
import {DialogFrame} from '../../ui/dialog/dialog-layout';
import {LanguageDialog} from '../language/main';
import {SandboxDialog} from '../sandbox/main';
import {ThemesDialog} from '../themes/main';
import {VoiceDialog} from '../voice/main';
import {WebSearchDialog} from '../web-search/main';
import type {SettingsDialogProps} from './types';
import {useSettings} from './hooks/use-settings';
import {SettingsConfigView} from './views/config-view';
import {SettingsSubject} from './views/settings-header';
import {SettingsFooterView, SettingsTabsView} from './views/tabs-view';

export function SettingsDialog(props: SettingsDialogProps) {
  const router = useOverlay();
  const state = useSettings(props, {
    openLanguage: width =>
      router.push('language', () => <LanguageDialog width={width} onClose={() => router.close()} />),
    openSandbox: width => router.push('sandbox', () => <SandboxDialog width={width} />),
    openThemes: scope => router.push('themes', () => <ThemesDialog {...props} scope={scope} />),
    openWebSearch: width =>
      router.push('web-search', () => <WebSearchDialog width={width} onClose={() => router.close()} />),
    openVoice: width => router.push('voice', () => <VoiceDialog width={width} onClose={() => router.close()} />),
  });

  return (
    <DialogFrame
      width={state.size.width}
      ruleGlyph="▔"
      header={{title: state.copy('Settings')}}
      onClose={() => state.router.close()}
      subject={<SettingsSubject state={state} />}
      body={
        <Show when={state.tab() === 'Config'} fallback={<SettingsTabsView state={state} />}>
          <SettingsConfigView state={state} />
        </Show>
      }
      footer={<SettingsFooterView state={state} />}
    />
  );
}
