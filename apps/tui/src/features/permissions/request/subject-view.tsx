/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {PermissionPromptRequest} from '@cosmew/contracts';
import {useTheme} from '../../../contexts/theme';
import {DiffView} from '../../../ui/content/diff';
import {DialogBody} from '../../../ui/dialog/dialog-layout';
import {safeText, TextLine} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {createsFile} from '../logic';
import type {TranslateFn} from '../types';
import type {RequestPresentation} from './presentation';

export function PermissionRequestSubject(props: {presentation: RequestPresentation; tr: TranslateFn}) {
  const {color} = useTheme();
  const ui = useUiTheme();
  const muted = () => color('foregroundMuted');

  return (
    <>
      {props.presentation.sandbox ? (
        <TextLine bold={props.presentation.escalation} color={props.presentation.escalation ? color('error') : muted()}>
          {props.presentation.sandbox}
        </TextLine>
      ) : null}
      {props.presentation.identity ? (
        <>
          <TextLine wrap="truncate-middle">
            {`${props.tr('Server', 'Máy chủ')}: ${props.presentation.identity[1]}`}
          </TextLine>
          <TextLine wrap="truncate-middle">
            {`${props.tr('Tool', 'Công cụ')}: ${props.presentation.identity[2]}`}
          </TextLine>
        </>
      ) : props.presentation.inlineCommand ? (
        <TextLine bold color={ui.color('command')}>
          {props.presentation.targetRows.join('\n')}
        </TextLine>
      ) : (
        <TextLine
          bold
          color={
            props.presentation.command ? ui.color('command') : props.presentation.path ? ui.color('path') : undefined
          }
        >
          {props.presentation.path
            ? props.presentation.pathLabel
            : props.presentation.targetRows[0] || props.tr('(empty)', '(trống)')}
        </TextLine>
      )}
      {props.presentation.command ? (
        <TextLine color={ui.color('path')}>{`${props.presentation.cwdPrefix}${props.presentation.cwdLabel}`}</TextLine>
      ) : null}
      {props.presentation.justificationRows.length ? (
        <TextLine bold>{props.presentation.justificationRows[0]!}</TextLine>
      ) : null}
      {props.presentation.firstArgument ? <TextLine>{props.presentation.firstArgument}</TextLine> : null}
      {props.presentation.trust ? (
        <TextLine bold>
          {props.tr('Trust only this settings content.', 'Chỉ tin cậy đúng nội dung cấu hình này.')}
        </TextLine>
      ) : null}
      {props.presentation.compactRule ? <TextLine color={muted()}>{props.presentation.compactRule}</TextLine> : null}
    </>
  );
}

export function PermissionRequestBody(props: {
  request: PermissionPromptRequest;
  presentation: RequestPresentation;
  width: number;
  maxRows: number;
  active: boolean;
  tr: TranslateFn;
}) {
  const {color} = useTheme();
  const muted = () => color('foregroundMuted');

  return (
    <DialogBody maxRows={props.maxRows} wheelStep={props.presentation.edit ? 3 : 1} active={props.active}>
      {props.presentation.edit && props.request.diffPreview ? (
        <DiffView
          diff={props.request.diffPreview}
          width={props.width}
          variant={createsFile(props.request) ? 'new' : 'update'}
        />
      ) : null}
      {props.presentation.extraTarget ? <TextLine>{props.presentation.extraTarget}</TextLine> : null}
      {props.presentation.command && props.presentation.cwdLabel !== props.presentation.cwd ? (
        <TextLine>{`${props.presentation.cwdPrefix}${safeText(props.presentation.cwd)}`}</TextLine>
      ) : null}
      {props.presentation.justificationRows.length > 1 ? (
        <TextLine>{props.presentation.justificationRows.slice(1).join('\n')}</TextLine>
      ) : null}
      {props.presentation.extraArguments ? <TextLine>{props.presentation.extraArguments}</TextLine> : null}
      {props.presentation.identity ? <TextLine color={muted()}>{props.presentation.target}</TextLine> : null}
      {props.request.subagent ? (
        <TextLine color={muted()}>
          {`${props.tr('Subagent', 'Tác nhân phụ')}: ${props.request.subagent.agentType} · ${props.request.subagent.description}`}
        </TextLine>
      ) : null}
      {props.presentation.trust && props.presentation.reason && !props.presentation.argumentsRaw ? (
        <TextLine color={muted()}>{props.presentation.reason}</TextLine>
      ) : null}
      <Show when={props.presentation.compactRule !== props.presentation.alwaysRule && props.presentation.alwaysRule}>
        {rule => <TextLine color={muted()}>{rule()}</TextLine>}
      </Show>
      {!props.presentation.trust &&
      props.presentation.reason &&
      props.presentation.justification !== props.presentation.reason &&
      props.presentation.reason !== props.presentation.argumentsRaw ? (
        <TextLine color={muted()}>{props.presentation.reason}</TextLine>
      ) : null}
    </DialogBody>
  );
}
