/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {BYPASS_PERMISSIONS_WARNING} from '@cosmew/contracts';
import {useTheme} from '../../../contexts/theme';
import {Box} from '../../../ui/primitives/primitives';
import {TextLine} from '../../../ui/primitives/text-line';
import type {RulesStudioController} from './inspector-router';
import {getTabNote} from './rules-list-model';

export function StudioIntro(props: {studio: RulesStudioController}) {
  const {color} = useTheme();
  const muted = () => color('foregroundMuted');

  return (
    <>
      <Show
        when={props.studio.tab() === 'Rules'}
        fallback={<TextLine>{getTabNote(props.studio.tab(), props.studio.tr)}</TextLine>}
      >
        <TextLine color={muted()}>{props.studio.filterBar()}</TextLine>
      </Show>
      <Show when={props.studio.permissionMode() === 'bypassPermissions'}>
        <TextLine color={color('error')}>
          {props.studio.tr(
            BYPASS_PERMISSIONS_WARNING,
            'CẢNH BÁO: Chế độ bỏ qua hỏi quyền tự duyệt thao tác sửa tệp, câu lệnh và truy cập mạng thông thường qua sandbox. Lệnh chạy tại thư mục bên ngoài vẫn cần phê duyệt. Sandbox (nếu bật), quy tắc từ chối và nhật ký kiểm toán vẫn có hiệu lực. Chỉ dùng trong môi trường có thể bỏ đi.',
          )}
        </TextLine>
      </Show>
      <Show when={props.studio.tab() === 'Mode & Trust'}>
        <Show
          when={!props.studio.narrow()}
          fallback={
            <TextLine color={muted()}>
              {props.studio.tr(
                `Sandbox ${props.studio.snapshot().sandbox.enabled ? 'on' : 'OFF'} · session grants ${props.studio.sessionGrantCount()}`,
                `Sandbox ${props.studio.snapshot().sandbox.enabled ? 'bật' : 'TẮT'} · ${props.studio.sessionGrantCount()} quyền trong phiên`,
              )}
            </TextLine>
          }
        >
          <>
            <TextLine color={muted()}>
              {props.studio.tr(
                `Sandbox: ${props.studio.snapshot().sandbox.enabled ? 'on' : 'OFF'} · Auto-allow sandboxed Bash: ${props.studio.snapshot().sandbox.autoAllowBashIfSandboxed ? 'on' : 'off'} · Allowed domains: ${props.studio.snapshot().sandbox.allowedDomains.length}`,
                `Sandbox: ${props.studio.snapshot().sandbox.enabled ? 'bật' : 'TẮT'} · Tự cho phép Bash trong sandbox: ${props.studio.snapshot().sandbox.autoAllowBashIfSandboxed ? 'bật' : 'tắt'} · Số tên miền được phép: ${props.studio.snapshot().sandbox.allowedDomains.length}`,
              )}
            </TextLine>
            <TextLine color={muted()}>
              {props.studio.tr(
                `Active grants: session grants ${props.studio.sessionGrantCount()} · Ctrl+X revoke`,
                `${props.studio.sessionGrantCount()} quyền đang dùng trong phiên · Ctrl+X để thu hồi`,
              )}
            </TextLine>
          </>
        </Show>
      </Show>
      <For each={props.studio.snapshot().diagnostics.slice(0, 2)}>
        {line => <TextLine color={muted()}>{line}</TextLine>}
      </For>
      <Show when={!props.studio.narrow() && !props.studio.compactRows()}>
        <Box height={1} />
      </Show>
    </>
  );
}
