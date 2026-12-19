/** @jsxImportSource @opentui/solid */
import {Match, Switch} from 'solid-js';
import type {DedicatedVoicePresetId} from '@cosmew/contracts';
import {OpenDialogTabs, openDialogInset} from '../../../ui/dialog/open-dialog';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import type {VoiceDialogController} from '../hooks/use-voice-dialog';
import {
  voiceControlsDetailLines,
  voiceLanguageDetailLines,
  voiceModelDetailLines,
  voiceProviderDetailLines,
} from '../presentation';
import type {VoiceControlOptionValue, VoiceModelOptionValue, VoiceStudioTab} from '../types';

export function VoiceTabsView(props: {controller: VoiceDialogController; embedded?: boolean}) {
  const c = () => props.controller;
  const tr = (en: string, vi: string) => c().tr(en, vi);
  const title = () => tr('Voice Dictation', 'Nhập Giọng nói');

  const topTabs = () => (props.embedded ? undefined : c().tabs());
  const topSelected = () => (props.embedded ? undefined : c().tab());
  const topOnSelect = () => (props.embedded ? undefined : c().switchTab);
  const embeddedTabs = () =>
    props.embedded ? (
      <OpenDialogTabs
        tabs={c().tabs()}
        selected={c().tab()}
        onSelect={c().switchTab}
        width={Math.max(16, c().size.width - openDialogInset(c().size.width) * 2)}
        isActive={!c().task.busy()}
      />
    ) : undefined;

  return (
    <Switch>
      <Match when={c().tab() === 'Models'}>
        <OpenDialogSelect<VoiceModelOptionValue, VoiceStudioTab>
          width={c().size.width}
          embedded={props.embedded}
          isActive={!c().task.busy()}
          title={title()}
          subtitle={c().subtitle()}
          searchInTitle
          placeholder={tr('Search STT models…', 'Tìm mô hình STT…')}
          tabs={topTabs()}
          selectedTab={topSelected()}
          onSelectTab={topOnSelect()}
          subheader={embeddedTabs()}
          options={c().modelsOptions()}
          query={c().modelsQuery()}
          onQueryChange={c().setModelsQuery}
          emptyText={tr(
            'No STT models configured yet. Press Tab or Ctrl+A to connect Groq, OpenAI, Gemini, or Local Whisper.',
            'Chưa có mô hình STT nào. Nhấn Tab hoặc Ctrl+A sang thẻ API riêng để kết nối Groq, OpenAI, Gemini hoặc Whisper local.',
          )}
          noMatchText={tr('No matching STT models.', 'Không có mô hình STT nào khớp bộ lọc.')}
          notice={c().notice()}
          detailLines={active => voiceModelDetailLines(active, c().status(), tr)}
          spaceMode="whenEmpty"
          spaceLabel={active =>
            !active || active.value.kind === 'auto'
              ? undefined
              : active.value.candidate.pinned
                ? tr('unpin', 'bỏ ghim')
                : tr('pin', 'ghim')
          }
          onSpace={opt => c().selectModelOption(opt)}
          selectLabel={active =>
            active?.value.kind === 'auto' ? tr('use auto', 'dùng tự động') : tr('select', 'chọn')
          }
          onSelect={opt => c().selectModelOption(opt)}
          keybinds={c().modelKeybinds()}
          onClose={c().handleClose}
        />
      </Match>

      <Match when={c().tab() === 'Providers'}>
        <OpenDialogSelect<DedicatedVoicePresetId, VoiceStudioTab>
          width={c().size.width}
          embedded={props.embedded}
          isActive={!c().task.busy()}
          title={title()}
          subtitle={c().subtitle()}
          searchInTitle
          placeholder={tr('Search dedicated Voice APIs…', 'Tìm nhà cung cấp API Voice riêng…')}
          tabs={topTabs()}
          selectedTab={topSelected()}
          onSelectTab={topOnSelect()}
          subheader={embeddedTabs()}
          options={c().providersOptions()}
          query={c().providersQuery()}
          onQueryChange={c().setProvidersQuery}
          notice={c().notice()}
          detailLines={active => voiceProviderDetailLines(active?.value, c().status(), tr)}
          spaceMode="whenEmpty"
          spaceLabel={active => {
            if (!active) return undefined;
            const on = c().status().dedicated?.preset === active.value && c().status().dedicated?.enabled;
            return on ? tr('disable', 'tắt') : tr('enable', 'bật');
          }}
          onSpace={opt => c().toggleProviderQuick(opt.value)}
          selectLabel={tr('actions', 'thao tác')}
          onSelect={opt => c().setSubView({kind: 'provider-actions', preset: opt.value})}
          keybinds={c().providerKeybinds()}
          onClose={c().handleClose}
        />
      </Match>

      <Match when={c().tab() === 'Controls'}>
        <OpenDialogSelect<VoiceControlOptionValue, VoiceStudioTab>
          width={c().size.width}
          embedded={props.embedded}
          isActive={!c().task.busy()}
          title={title()}
          subtitle={c().subtitle()}
          searchInTitle
          placeholder={tr('Filter microphones & shortcuts…', 'Lọc microphone & phím điều khiển…')}
          tabs={topTabs()}
          selectedTab={topSelected()}
          onSelectTab={topOnSelect()}
          subheader={embeddedTabs()}
          options={c().controlsOptions()}
          query={c().controlsQuery()}
          onQueryChange={c().setControlsQuery}
          notice={c().notice()}
          detailLines={active => voiceControlsDetailLines(active, c().status(), tr)}
          spaceMode="whenEmpty"
          spaceLabel={active =>
            active?.value.kind === 'select-device' ? tr('use mic', 'chọn mic') : tr('toggle', 'đổi')
          }
          onSpace={opt => c().selectControlOption(opt)}
          selectLabel={active =>
            active?.value.kind === 'select-device' ? tr('select mic', 'chọn mic') : tr('toggle', 'đổi')
          }
          onSelect={opt => c().selectControlOption(opt)}
          onClose={c().handleClose}
        />
      </Match>

      <Match when={c().tab() === 'Language'}>
        <OpenDialogSelect<string, VoiceStudioTab>
          width={c().size.width}
          embedded={props.embedded}
          isActive={!c().task.busy()}
          title={title()}
          subtitle={c().subtitle()}
          searchInTitle
          placeholder={tr('Search languages (vi, en, ja, auto…)…', 'Tìm ngôn ngữ (vi, en, ja, auto…)…')}
          tabs={topTabs()}
          selectedTab={topSelected()}
          onSelectTab={topOnSelect()}
          subheader={embeddedTabs()}
          options={c().languageOptions()}
          query={c().languageQuery()}
          onQueryChange={c().setLanguageQuery}
          notice={c().notice()}
          detailLines={active => voiceLanguageDetailLines(active, tr)}
          selectLabel={tr('set language', 'chọn ngôn ngữ')}
          onSelect={opt => c().selectLanguageOption(opt)}
          onClose={c().handleClose}
        />
      </Match>
    </Switch>
  );
}
