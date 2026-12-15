/** @jsxImportSource @opentui/solid */
import {For, Match, Show, Switch} from 'solid-js';
import type {Provider} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {InspectorActions, type InspectorActionItem} from '../../../ui/layout/master-detail';
import {StudioMetaGrid, StudioProblemCard, StudioSection} from '../../../ui/layout/studio-chrome';
import {TextLine, safeText, wrapText} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {effortNotice, hasBudgetHint, levelsFor, type ModelPickerEntry} from '../logic';
import {buildConnectedModelMetaRows, buildDisconnectedModelMetaRows, isPrimaryClick} from '../list-model';
import type {TranslateFn} from '../types';

export function ModelInspector(props: {
  detailWidth: number;
  entry: ModelPickerEntry | undefined;
  provider: Provider | undefined;
  isEmptyRecent: boolean;
  isCurrent: boolean;
  activeEffort: string;
  language: UiLanguage;
  t: TranslateFn;
  busy: boolean;
  mainInputEnabled: boolean;
  actions: readonly InspectorActionItem[];
  detailFocused: boolean;
  actionCursor: number;
  onInvokeAction: (idx: number) => void;
  onSelectEntry: (entry: ModelPickerEntry) => void;
  onPickEffort: (accountId: string, modelId: string, level: string) => void;
}) {
  const theme = useTheme();
  const ui = useUiTheme();

  return (
    <Switch
      fallback={
        <Box flexDirection="column" width={props.detailWidth} minWidth={0}>
          <TextLine color={theme.color('foregroundMuted')}>
            {props.isEmptyRecent
              ? props.t(
                  'No recently used models yet. Switch to All Models to choose one.',
                  'Chưa có mô hình dùng gần đây. Mở Tất cả mô hình để chọn.',
                )
              : props.t(
                  'Select a model or provider to inspect limits and reasoning effort.',
                  'Chọn mô hình hoặc nhà cung cấp để xem giới hạn và mức suy luận.',
                )}
          </TextLine>
          <InspectorActions
            actions={props.actions}
            focused={props.detailFocused}
            cursor={props.actionCursor}
            onInvoke={props.onInvokeAction}
            arrowHint={false}
          />
        </Box>
      }
    >
      <Match when={props.entry && props.entry.kind === 'connect' ? props.entry : undefined}>
        <Box flexDirection="column" width={props.detailWidth} minWidth={0}>
          <Text bold color={ui.color('rule')} wrap="truncate-end">
            {props.t('Connect custom or other provider', 'Kết nối nhà cung cấp khác')}
          </Text>
          <Box marginTop={1} flexDirection="column" minWidth={0}>
            <For
              each={wrapText(
                props.t(
                  'Sign in to a built-in AI provider or configure a custom OpenAI-compatible or Anthropic gateway endpoint.',
                  'Đăng nhập vào nhà cung cấp tích hợp hoặc cấu hình điểm cuối tương thích với OpenAI hay Anthropic.',
                ),
                Math.max(16, props.detailWidth - 2),
              )}
            >
              {line => <TextLine color={theme.color('foregroundMuted')}>{line}</TextLine>}
            </For>
          </Box>
          <InspectorActions
            actions={props.actions}
            focused={props.detailFocused}
            cursor={props.actionCursor}
            onInvoke={props.onInvokeAction}
            arrowHint={false}
          />
        </Box>
      </Match>

      <Match when={props.entry && props.entry.kind === 'disconnected' ? props.entry : undefined}>
        {entry => {
          const rows = () => buildDisconnectedModelMetaRows(entry(), props.provider, props.t);
          return (
            <Box flexDirection="column" width={props.detailWidth} minWidth={0}>
              <Text bold color={ui.color('rule')} wrap="truncate-end">
                {safeText(entry().modelId ? `${entry().modelId} · ${entry().providerName}` : entry().providerName)}
              </Text>
              <StudioSection
                title={props.t('Model details', 'Chi tiết mô hình')}
                width={props.detailWidth}
                divider
                marginTop={1}
              >
                <StudioMetaGrid width={props.detailWidth} rows={rows()} />
              </StudioSection>
              <Box marginTop={1} flexDirection="column" minWidth={0}>
                <StudioProblemCard
                  title={props.t('Provider not connected', 'Nhà cung cấp chưa kết nối')}
                  explanation={`Sign in to ${entry().providerName} to load live models and start coding with this provider. Credentials are stored safely in your OS keyring.`}
                  quickFixLabel={props.t('press Enter (Sign in)', 'nhấn Enter để đăng nhập')}
                  onQuickFix={() => props.onSelectEntry(entry())}
                  isActive={!props.busy}
                  width={Math.max(16, props.detailWidth - 2)}
                />
              </Box>
              <InspectorActions
                actions={props.actions}
                focused={props.detailFocused}
                cursor={props.actionCursor}
                onInvoke={props.onInvokeAction}
                arrowHint={false}
              />
            </Box>
          );
        }}
      </Match>

      <Match when={props.entry}>
        {entry => {
          const effs = () => levelsFor(entry().model);
          const effOptions = () => ['default', ...effs()];
          const metaRows = () =>
            buildConnectedModelMetaRows({
              entry: entry(),
              provider: props.provider,
              isCurrent: props.isCurrent,
              language: props.language,
              t: props.t,
            });
          return (
            <Box flexDirection="column" width={props.detailWidth} minWidth={0}>
              <Text bold color={ui.color('rule')} wrap="truncate-end">
                {safeText(entry().modelId ?? entry().label)}
              </Text>
              <StudioSection
                title={props.t('Model details', 'Chi tiết mô hình')}
                width={props.detailWidth}
                divider
                marginTop={1}
              >
                <StudioMetaGrid width={props.detailWidth} rows={metaRows()} />
              </StudioSection>
              <Show when={entry().model}>
                {modelInfo => (
                  <>
                    <Show when={modelInfo().capabilities.tools === 'unsupported'}>
                      <Box marginTop={1} flexDirection="column" minWidth={0}>
                        <StudioProblemCard
                          title={props.t('Tools disabled (Chat only)', 'Công cụ bị tắt (chỉ chat)')}
                          explanation={props.t(
                            'This model does not support tool calling; coding tools will be unavailable.',
                            'Mô hình này không hỗ trợ gọi công cụ. Các công cụ lập trình sẽ không khả dụng.',
                          )}
                          tone="warning"
                          width={Math.max(16, props.detailWidth - 2)}
                        />
                      </Box>
                    </Show>
                    <StudioSection
                      title={props.t('Reasoning effort (←/→ or click)', 'Mức suy luận (←/→ hoặc nhấp)')}
                      width={props.detailWidth}
                      marginTop={1}
                    >
                      <Show
                        when={effs().length > 0}
                        fallback={
                          <For
                            each={wrapText(
                              effortNotice(modelInfo(), props.provider, props.language),
                              Math.max(16, props.detailWidth - 2),
                            )}
                          >
                            {line => <TextLine color={theme.color('foregroundMuted')}>{line}</TextLine>}
                          </For>
                        }
                      >
                        <Box flexWrap="wrap">
                          <For each={effOptions()}>
                            {(level, at) => {
                              const picked = () => props.activeEffort === level;
                              return (
                                <Box
                                  marginLeft={at() ? 1 : 0}
                                  onMouseDown={event => {
                                    if (!isPrimaryClick(event)) return;
                                    event.stopPropagation();
                                    const current = entry();
                                    if (props.mainInputEnabled && current.accountId && current.modelId) {
                                      props.onPickEffort(current.accountId, current.modelId, level);
                                    }
                                  }}
                                >
                                  <Text
                                    bold={picked()}
                                    color={picked() ? ui.color('selected') : theme.color('foregroundMuted')}
                                  >
                                    {picked() ? `[${level}]` : ` ${level} `}
                                  </Text>
                                </Box>
                              );
                            }}
                          </For>
                        </Box>
                      </Show>
                      <Show when={hasBudgetHint(modelInfo(), props.provider)}>
                        <TextLine color={theme.color('foregroundMuted')}>
                          {props.t(
                            'Budget-based thinking: level sets the token budget',
                            'Mức suy luận quyết định ngân sách token',
                          )}
                        </TextLine>
                      </Show>
                    </StudioSection>
                  </>
                )}
              </Show>
              <InspectorActions
                actions={props.actions}
                focused={props.detailFocused}
                cursor={props.actionCursor}
                onInvoke={props.onInvokeAction}
                arrowHint={false}
              />
            </Box>
          );
        }}
      </Match>
    </Switch>
  );
}
