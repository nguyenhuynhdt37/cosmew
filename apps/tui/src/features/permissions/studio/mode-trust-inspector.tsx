/** @jsxImportSource @opentui/solid */
import {For, Match, Show, Switch, createMemo} from 'solid-js';
import type {PermissionMode, PermissionSettingsSnapshot} from '@cosmew/contracts';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {InspectorActions, type InspectorActionItem} from '../../../ui/layout/master-detail';
import {StudioMetaGrid, StudioProblemCard, StudioSection, type StudioMetaRow} from '../../../ui/layout/studio-chrome';
import {TextLine, safeText, wrapText} from '../../../ui/primitives/text-line';
import {getModeHint, getModeLabel, getScopeLabel} from './rules-list-model';

export interface ModeTrustInspectorProps {
  highlight: string;
  snapshot: PermissionSettingsSnapshot;
  permissionMode: PermissionMode;
  sessionGrantCount: number;
  detailWidth: number;
  effectiveRows: number;
  actions: readonly InspectorActionItem[];
  detailFocused: boolean;
  actionCursor: number;
  onInvokeAction: (index: number) => void;
}

export function ModeTrustInspector(props: ModeTrustInspectorProps) {
  const {color} = useTheme();
  const tr = useTranslateText();
  const muted = () => color('foregroundMuted');

  const cardWidth = () => Math.max(16, props.detailWidth - 2);
  const sectionGap = () => (props.effectiveRows >= 34 ? 1 : 0);
  const maxPendingGrants = () => (props.effectiveRows >= 30 ? 10 : props.effectiveRows >= 22 ? 6 : 3);
  const maxModePendingGrants = () => (props.effectiveRows >= 30 ? 8 : 3);

  const modeProtectionRows = createMemo<StudioMetaRow[]>(() => [
    {
      label: tr('Active mode', 'Chế độ hiện tại'),
      value: getModeLabel(props.permissionMode, tr),
      tone: props.permissionMode === 'bypassPermissions' ? 'error' : 'accent',
    },
    {
      label: 'Sandbox',
      value: props.snapshot.sandbox.enabled ? tr('Enabled', 'Bật') : tr('Disabled', 'Tắt'),
      tone: props.snapshot.sandbox.enabled ? 'success' : 'warning',
    },
    {
      label: tr('Auto-allow Bash', 'Tự cho phép Bash'),
      value: props.snapshot.sandbox.autoAllowBashIfSandboxed ? tr('Enabled', 'Bật') : tr('Disabled', 'Tắt'),
      tone: props.snapshot.sandbox.autoAllowBashIfSandboxed ? 'success' : 'foregroundMuted',
    },
    {
      label: tr('Allowed domains', 'Tên miền được phép'),
      value: String(props.snapshot.sandbox.allowedDomains.length),
      tone: 'info',
    },
    {
      label: tr('Session grants', 'Quyền trong phiên'),
      value: tr(
        `${props.sessionGrantCount} active (Ctrl+X revoke)`,
        `${props.sessionGrantCount} đang dùng (Ctrl+X để thu hồi)`,
      ),
      tone: props.sessionGrantCount > 0 ? 'info' : 'foregroundMuted',
    },
  ]);

  const selectedMode = () =>
    props.highlight.startsWith('mode:') ? (props.highlight.slice(5) as PermissionMode) : null;
  const pendingItem = () => props.snapshot.pendingTrust.find(p => props.highlight.endsWith(`:${p.path}`));

  return (
    <Switch>
      <Match when={selectedMode()}>
        {mode => (
          <Box flexDirection="column" width={props.detailWidth} minWidth={0}>
            <Text bold color={color('accent')} wrap="truncate-end">
              {getModeLabel(mode(), tr)}
            </Text>
            <StudioSection
              title={tr('Mode & protection', 'Chế độ và bảo vệ')}
              width={props.detailWidth}
              divider
              marginTop={sectionGap()}
            >
              <StudioMetaGrid width={props.detailWidth} rows={modeProtectionRows()} />
            </StudioSection>
            <StudioSection
              title={tr('Selected mode', 'Chế độ đã chọn')}
              width={props.detailWidth}
              marginTop={sectionGap()}
            >
              <For each={wrapText(getModeHint(mode(), tr), cardWidth())}>{line => <TextLine>{line}</TextLine>}</For>
            </StudioSection>
            <Show when={props.snapshot.pendingTrust.length > 0}>
              <StudioSection
                title={tr('Pending repository trust', 'Cấu hình đang chờ phê duyệt')}
                width={props.detailWidth}
                marginTop={sectionGap()}
                tone="warning"
              >
                <For each={props.snapshot.pendingTrust.slice(0, props.effectiveRows >= 30 ? 4 : 2)}>
                  {p => (
                    <>
                      <TextLine color={muted()}>{`${getScopeLabel(p.scope, tr)}: ${safeText(p.path)}`}</TextLine>
                      <For each={p.grants.slice(0, maxModePendingGrants())}>
                        {g => <TextLine>{`  • ${safeText(g)}`}</TextLine>}
                      </For>
                      <Show when={p.grants.length > maxModePendingGrants()}>
                        <TextLine color={muted()}>
                          {tr(
                            `  … +${p.grants.length - maxModePendingGrants()} more grants`,
                            `  … còn ${p.grants.length - maxModePendingGrants()} quyền`,
                          )}
                        </TextLine>
                      </Show>
                    </>
                  )}
                </For>
              </StudioSection>
            </Show>
            <InspectorActions
              actions={props.actions}
              focused={props.detailFocused}
              cursor={props.actionCursor}
              onInvoke={props.onInvokeAction}
              arrowHint={false}
            />
          </Box>
        )}
      </Match>
      <Match when={pendingItem()}>
        {item => (
          <Box flexDirection="column" width={props.detailWidth} minWidth={0}>
            <StudioProblemCard
              title={tr(
                `Untrusted ${item().scope} settings (SHA-256)`,
                `Cấu hình ${getScopeLabel(item().scope, tr)} chưa được tin cậy (SHA-256)`,
              )}
              explanation={tr(
                'Settings inside this repository are ignored until you explicitly approve this exact SHA-256 content.',
                'Cosmew bỏ qua cấu hình trong kho mã này cho đến khi bạn duyệt đúng nội dung theo mã SHA-256.',
              )}
              width={cardWidth()}
            />
            <TextLine color={muted()}>{safeText(item().path)}</TextLine>
            <StudioSection
              title={tr('Mode & protection', 'Chế độ và bảo vệ')}
              width={props.detailWidth}
              divider
              marginTop={sectionGap()}
            >
              <StudioMetaGrid width={props.detailWidth} rows={modeProtectionRows()} />
            </StudioSection>
            <StudioSection
              title={tr('Pending repository trust', 'Cấu hình đang chờ phê duyệt')}
              width={props.detailWidth}
              marginTop={sectionGap()}
              tone="warning"
            >
              <TextLine color={color('warning')}>
                {tr('What this file would grant if trusted:', 'Quyền tệp sẽ cấp nếu được tin cậy:')}
              </TextLine>
              <For each={item().grants.slice(0, maxPendingGrants())}>
                {grant => <TextLine>{`  • ${safeText(grant)}`}</TextLine>}
              </For>
              <Show when={item().grants.length > maxPendingGrants()}>
                <TextLine color={muted()}>
                  {tr(
                    `  … +${item().grants.length - maxPendingGrants()} more grants`,
                    `  … còn ${item().grants.length - maxPendingGrants()} quyền`,
                  )}
                </TextLine>
              </Show>
            </StudioSection>
            <InspectorActions
              actions={props.actions}
              focused={props.detailFocused}
              cursor={props.actionCursor}
              onInvoke={props.onInvokeAction}
              arrowHint={false}
            />
          </Box>
        )}
      </Match>
    </Switch>
  );
}
