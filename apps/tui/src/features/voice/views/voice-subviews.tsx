/** @jsxImportSource @opentui/solid */
import {Match, Switch} from 'solid-js';
import {DEDICATED_VOICE_PRESETS} from '@cosmew/contracts';
import {OpenDialogConfirm} from '../../../ui/dialog/open-dialog-confirm';
import {OpenDialogPrompt} from '../../../ui/dialog/open-dialog-prompt';
import {OpenDialogSelect} from '../../../ui/dialog/open-dialog-select/main';
import type {VoiceDialogController} from '../hooks/use-voice-dialog';
import {buildVoiceProviderActionOptions} from '../options';
import {voiceProviderDetailLines} from '../presentation';
import type {VoiceProviderActionId, VoiceSubView} from '../types';

export function VoiceSubViewRouter(props: {
  subView: VoiceSubView;
  controller: VoiceDialogController;
  embedded?: boolean;
}) {
  const c = () => props.controller;
  const tr = (en: string, vi: string) => c().tr(en, vi);
  const presetMeta = () => DEDICATED_VOICE_PRESETS.find(p => p.id === props.subView.preset)!;

  const backToRoot = () => {
    if (c().task.busy()) return;
    c().setPromptError(undefined);
    c().setSubView(null);
  };

  return (
    <Switch>
      <Match when={props.subView.kind === 'provider-actions'}>
        <OpenDialogSelect<VoiceProviderActionId>
          width={c().size.width}
          embedded={props.embedded}
          filterable={false}
          isActive={!c().task.busy()}
          title={presetMeta().label}
          subtitle={`${presetMeta().defaultModel} · ${presetMeta().wire}`}
          closeLabel={tr('esc back', 'esc quay lại')}
          options={buildVoiceProviderActionOptions(props.subView.preset, c().status(), tr)}
          notice={c().notice()}
          detailLines={() => voiceProviderDetailLines(props.subView.preset, c().status(), tr)}
          onSelect={opt => c().runProviderAction(props.subView.preset, opt.value)}
          onClose={backToRoot}
        />
      </Match>

      <Match when={props.subView.kind === 'prompt-key'}>
        <OpenDialogPrompt
          width={c().size.width}
          embedded={props.embedded}
          title={tr(`${presetMeta().label} API Key`, `Khóa API ${presetMeta().label}`)}
          subtitle={`${presetMeta().defaultBaseURL} · ${presetMeta().defaultModel}`}
          description={[
            tr(
              `Saved encrypted in SecureVault${presetMeta().defaultEnvVar ? ` (overrides ${presetMeta().defaultEnvVar})` : ''} and never written to settings.json.`,
              `Lưu mã hóa trong SecureVault${presetMeta().defaultEnvVar ? ` (ưu tiên hơn ${presetMeta().defaultEnvVar})` : ''}, không bao giờ ghi ra settings.json.`,
            ),
            tr(
              'Dedicated to Voice STT only — keeps your active coding model untouched.',
              'Dành riêng cho nhận diện giọng nói — giữ nguyên mô hình chat/coding đang dùng.',
            ),
          ]}
          placeholder={tr(
            `Paste ${presetMeta().defaultEnvVar ?? 'API key'}…`,
            `Dán ${presetMeta().defaultEnvVar ?? 'khóa API'}…`,
          )}
          masked={true}
          maxLength={4096}
          submitLabel={tr('save & activate', 'lưu & kích hoạt')}
          error={c().promptError()}
          busy={c().task.busy()}
          busyText={c().busyLabel()}
          onConfirm={val => c().confirmApiKeyPrompt(props.subView.preset, val)}
          onCancel={backToRoot}
        />
      </Match>

      <Match when={props.subView.kind === 'prompt-endpoint'}>
        <OpenDialogPrompt
          width={c().size.width}
          embedded={props.embedded}
          title={tr(`${presetMeta().label} Endpoint`, `Điểm cuối ${presetMeta().label}`)}
          subtitle={presetMeta().wire}
          description={[
            tr(
              'Enter base URL (and optional |modelId), e.g. http://127.0.0.1:8080/v1|whisper-large-v3-turbo',
              'Nhập URL gốc (kèm |modelId tùy chọn), vd: http://127.0.0.1:8080/v1|whisper-large-v3-turbo',
            ),
          ]}
          initialValue={`${
            c().status().dedicated?.preset === props.subView.preset
              ? c().status().dedicated!.baseURL
              : presetMeta().defaultBaseURL
          }|${
            c().status().dedicated?.preset === props.subView.preset
              ? c().status().dedicated!.modelId
              : presetMeta().defaultModel
          }`}
          placeholder="http://127.0.0.1:8080/v1|whisper-large-v3-turbo"
          masked={false}
          maxLength={2048}
          submitLabel={tr('save endpoint', 'lưu điểm cuối')}
          error={c().promptError()}
          busy={c().task.busy()}
          busyText={c().busyLabel()}
          onConfirm={val => c().confirmEndpointPrompt(props.subView.preset, val)}
          onCancel={backToRoot}
        />
      </Match>

      <Match when={props.subView.kind === 'confirm-delete-key'}>
        <OpenDialogConfirm
          width={c().size.width}
          embedded={props.embedded}
          title={tr(`Delete ${presetMeta().label} Vault Key`, `Xóa khóa Vault ${presetMeta().label}`)}
          subtitle={presetMeta().defaultBaseURL}
          message={tr(
            `Remove the saved ${presetMeta().label} API key from SecureVault and disable this dedicated Voice endpoint?`,
            `Xóa khóa API ${presetMeta().label} đã lưu trong SecureVault và tắt điểm cuối Voice riêng này?`,
          )}
          confirmLabel={tr('Delete key', 'Xóa khóa')}
          cancelLabel={tr('Cancel', 'Hủy')}
          confirmTone="error"
          busy={c().task.busy()}
          busyText={c().busyLabel()}
          onConfirm={() => c().confirmDeleteVaultKey(props.subView.preset)}
          onCancel={backToRoot}
        />
      </Match>
    </Switch>
  );
}
