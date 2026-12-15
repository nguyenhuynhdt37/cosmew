/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import type {PermissionPromptRequest} from '@cosmew/contracts';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {Box} from '../../../ui/primitives/primitives';
import {StudioMetaGrid, StudioSection} from '../../../ui/layout/studio-chrome';
import {TextLine, safeText, wrapText} from '../../../ui/primitives/text-line';
import {getOutcomeLabel} from './rules-list-model';

export interface BlockedInspectorProps {
  highlight: string;
  blocked: readonly PermissionPromptRequest[];
  detailWidth: number;
}

export function BlockedInspector(props: BlockedInspectorProps) {
  const {color} = useTheme();
  const tr = useTranslateText();
  const muted = () => color('foregroundMuted');
  const selected = () => props.blocked.find(b => b.approvalId === props.highlight);

  return (
    <Box flexDirection="column" width={props.detailWidth} minWidth={0}>
      <StudioSection
        title={tr('Blocked request details', 'Chi tiết yêu cầu bị chặn')}
        width={props.detailWidth}
        divider
        tone="accent"
      >
        <Show
          when={selected()}
          fallback={
            <Box marginTop={1} minWidth={0}>
              <TextLine color={muted()}>
                {tr(
                  'No denied, dismissed, or expired tool requests in this session.',
                  'Phiên này chưa có yêu cầu công cụ bị từ chối, đóng hoặc hết hạn.',
                )}
              </TextLine>
            </Box>
          }
        >
          {r => (
            <StudioMetaGrid
              width={props.detailWidth}
              marginTop={1}
              rows={[
                {label: tr('Action', 'Thao tác'), value: safeText(r().action)},
                {label: tr('Target', 'Đích'), value: safeText(r().target)},
                {
                  label: tr('Outcome', 'Kết quả'),
                  value: safeText(getOutcomeLabel(r().status, tr)),
                  tone: r().status === 'denied' ? 'error' : 'warning',
                },
                ...(r().reason ? [{label: tr('Reason', 'Lý do'), value: safeText(r().reason)}] : []),
              ]}
            />
          )}
        </Show>
      </StudioSection>
    </Box>
  );
}

export interface WorkspaceInspectorProps {
  highlight: string;
  workspace: string;
  detailWidth: number;
}

export function WorkspaceInspector(props: WorkspaceInspectorProps) {
  const {color} = useTheme();
  const tr = useTranslateText();
  const muted = () => color('foregroundMuted');
  const cardWidth = () => Math.max(16, props.detailWidth - 2);
  const dirValue = () =>
    props.highlight.replace(/^ws:/, '') === 'root' || !props.highlight
      ? props.workspace
      : props.highlight.replace(/^ws:/, '');
  const dirScope = () =>
    props.highlight === 'ws:root' || !props.highlight
      ? tr('Working directory (project root)', 'Thư mục làm việc (gốc dự án)')
      : tr('Additional trusted directory', 'Thư mục bổ sung đã tin cậy');

  return (
    <Box flexDirection="column" width={props.detailWidth} minWidth={0}>
      <StudioSection
        title={tr('Working directories & hard guards', 'Thư mục làm việc và bảo vệ bắt buộc')}
        width={props.detailWidth}
        divider
        tone="accent"
      >
        <StudioMetaGrid
          width={props.detailWidth}
          marginTop={1}
          rows={[
            {label: tr('Directory', 'Thư mục'), value: safeText(dirValue())},
            {label: tr('Scope', 'Phạm vi'), value: dirScope(), tone: 'info'},
            {
              label: tr('Hard guards', 'Bảo vệ bắt buộc'),
              value: '.git, .cosmew, ~/.ssh, ~/.aws, keychain',
              tone: 'warning',
            },
          ]}
        />
      </StudioSection>
      <StudioSection title={tr('Access boundary', 'Phạm vi truy cập')} width={props.detailWidth} marginTop={1}>
        <For
          each={wrapText(
            tr(
              'Read/Edit/Write/LSP tools allow files in these directories. Paths outside ask permission per operation.',
              'Các công cụ Read/Edit/Write/LSP dùng được trong các thư mục này. Cosmew hỏi quyền cho từng thao tác với đường dẫn bên ngoài.',
            ),
            cardWidth(),
          )}
        >
          {line => <TextLine color={muted()}>{line}</TextLine>}
        </For>
        <For
          each={wrapText(
            tr(
              '.git, .cosmew, ~/.ssh, ~/.aws, keychain, and secret credential paths always remain protected.',
              '.git, .cosmew, ~/.ssh, ~/.aws, keychain và đường dẫn chứa thông tin xác thực luôn được bảo vệ.',
            ),
            cardWidth(),
          )}
        >
          {line => <TextLine color={muted()}>{line}</TextLine>}
        </For>
      </StudioSection>
    </Box>
  );
}
