/** @jsxImportSource @opentui/solid */
import type {ModelInfo} from '@cosmew/contracts';
import {For, Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {TextLine, safeText, wrapText} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import type {PickerItem} from '../../../ui/input/list-picker';
import {modelLimitsLabel} from '../../models/logic';
import type {ConnectProviderState} from '../types';
import {customAuthLabel, customProtocolLabel, customStepProgress} from '../constants';

/** Thẻ tóm tắt trực tiếp chỉ đọc cho Custom Provider Wizard. Không bao giờ hiển thị giá trị bí mật thô. */
export function CustomProviderSummaryCard(props: {
  state: ConnectProviderState;
  width: number;
  hasCustomApiKey?: boolean;
  highlightedModel?: ModelInfo;
  highlightedOption?: PickerItem;
}) {
  const theme = useTheme();
  const ui = useUiTheme();
  const muted = () => theme.color('foregroundMuted');
  const custom = () => props.state.custom;
  const progress = () => customStepProgress(props.state);

  const credentialStatus = () => {
    const draft = custom();
    if (draft.authChoice === 'none') return 'None (no credential stored)';
    if (draft.authChoice === 'env') return draft.envKey ? `$${safeText(draft.envKey)}` : '(pending env var name)';
    if (props.hasCustomApiKey) return 'Entered (staged for OS keyring)';
    return draft.editingId ? 'Keep existing OS keyring key' : 'Pending (OS keyring only)';
  };

  const modelsSummary = () => {
    const draft = custom();
    if (draft.models.length > 0) {
      const preview = draft.models.slice(0, 3).map(safeText).join(', ');
      return `${draft.models.length} saved (${preview}${draft.models.length > 3 ? ', …' : ''})`;
    }
    if (draft.fetchedModels.length > 0) {
      return `${draft.fetchedModels.length} fetched via GET /models`;
    }
    return '(pending)';
  };

  return (
    <Box flexDirection="column" width={props.width} minWidth={0}>
      <Text bold color={ui.color('rule')} wrap="truncate-end">
        {custom().editingId ? 'Edit custom provider' : 'Custom provider summary'}
      </Text>
      <Show when={progress()}>{label => <TextLine color={muted()}>{label()}</TextLine>}</Show>
      <Box marginTop={1} flexDirection="column" minWidth={0}>
        <TextLine>{`Name: ${custom().name ? safeText(custom().name) : '(pending)'}`}</TextLine>
        <TextLine>{`Slug: ${custom().id ? safeText(custom().id) : '(pending)'}`}</TextLine>
        <TextLine>{`URL: ${custom().baseURL ? safeText(custom().baseURL) : '(pending)'}`}</TextLine>
        <TextLine>{`Protocol: ${customProtocolLabel(custom().protocol)}`}</TextLine>
        <TextLine>{`Auth: ${customAuthLabel(custom().authChoice)}`}</TextLine>
        <TextLine color={props.hasCustomApiKey || custom().envKey ? theme.color('success') : muted()}>
          {`${custom().authChoice === 'env' ? 'Env var' : 'Keyring'}: ${credentialStatus()}`}
        </TextLine>
        <TextLine>{`Models: ${modelsSummary()}`}</TextLine>
      </Box>
      <Show when={props.highlightedModel}>
        {model => (
          <Box marginTop={1} flexDirection="column" minWidth={0}>
            <Text bold color={ui.color('accent')} wrap="truncate-end">
              {safeText(model().id)}
            </Text>
            <Show when={modelLimitsLabel(model()) || model().name}>
              {meta => <TextLine color={muted()}>{safeText(meta())}</TextLine>}
            </Show>
          </Box>
        )}
      </Show>
      <Show when={!props.highlightedModel && props.highlightedOption?.description}>
        {desc => (
          <Box marginTop={1} flexDirection="column" minWidth={0}>
            <For each={wrapText(safeText(desc()), Math.max(16, props.width - 2))}>
              {line => <TextLine color={muted()}>{line}</TextLine>}
            </For>
          </Box>
        )}
      </Show>
      <Box marginTop={1} flexDirection="column" minWidth={0}>
        <For
          each={wrapText(
            'Writes provider entry to ~/.cosmew/config.toml. API keys stay in OS keyring and are never written in plaintext.',
            Math.max(16, props.width - 2),
          )}
        >
          {line => <TextLine color={muted()}>{line}</TextLine>}
        </For>
      </Box>
    </Box>
  );
}
