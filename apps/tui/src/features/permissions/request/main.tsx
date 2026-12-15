/** @jsxImportSource @opentui/solid */
import {Show, createMemo} from 'solid-js';
import {OptionList, type OptionItem} from '../../../ui/input/option-list';
import {useTheme} from '../../../contexts/theme';
import {ClickableFooterBar} from '../../../ui/layout/action-bar';
import {DialogBody, DialogFrame} from '../../../ui/dialog/dialog-layout';
import {DiffView} from '../../../ui/content/diff';
import {Text} from '../../../ui/primitives/primitives';
import {TextLine, safeText} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {sliceCursorWindow} from '../../../ui/input/text-cursor';
import {createsFile, permissionChoiceLabel} from '../logic';
import {acceptEditsCopy, vietnamesePermissionChoice} from '../copy';
import type {PermissionRequestDialogProps} from '../types';
import {usePermissionRequest} from './use-permission-request';

export function PermissionRequestDialog(props: PermissionRequestDialogProps) {
  const ctrl = usePermissionRequest(props);
  const {color} = useTheme();
  const ui = useUiTheme();

  const optionItems = createMemo<OptionItem[]>(() =>
    ctrl.items().map(item => ({
      id: item.id,
      label:
        ctrl.language() === 'vi'
          ? vietnamesePermissionChoice(item, props.request, ctrl.terse())
          : permissionChoiceLabel(item, props.request, ctrl.terse()),
      content:
        item.id === 'acceptEdits' && !ctrl.terse()
          ? () => (
              <>
                {ctrl.tr('Yes, and switch to ', acceptEditsCopy.prefix)}
                <Text bold>
                  {ctrl.tr('accept edits (auto-approve file edits and common file commands)', acceptEditsCopy.mode)}
                </Text>
                {ctrl.tr(' for this session ', acceptEditsCopy.session)}
                <Text bold>(shift+tab)</Text>
              </>
            )
          : undefined,
    })),
  );

  const muted = () => color('foregroundMuted');
  const frameAccent = () => {
    const p = ctrl.presentation();
    return p.escalation ? color('error') : p.outside || p.highRisk ? color('warning') : ui.color('rule');
  };

  return (
    <DialogFrame
      width={ctrl.size.width}
      accent={frameAccent()}
      ruleGlyph={ctrl.veryShort() ? false : undefined}
      header={{
        title: ctrl.presentation().displayTitle,
        subtitle:
          ctrl.queueCount() > 1
            ? ctrl.tr(`(1 of ${ctrl.queueCount()} pending)`, `(1/${ctrl.queueCount()} đang chờ)`)
            : undefined,
        status: ctrl.presentation().headerStatus,
      }}
      subject={
        <>
          {ctrl.presentation().sandbox ? (
            <TextLine
              bold={ctrl.presentation().escalation}
              color={ctrl.presentation().escalation ? color('error') : muted()}
            >
              {ctrl.presentation().sandbox!}
            </TextLine>
          ) : null}
          {ctrl.presentation().identity ? (
            <>
              <TextLine wrap="truncate-middle">
                {`${ctrl.tr('Server', 'Máy chủ')}: ${ctrl.presentation().identity![1]}`}
              </TextLine>
              <TextLine wrap="truncate-middle">
                {`${ctrl.tr('Tool', 'Công cụ')}: ${ctrl.presentation().identity![2]}`}
              </TextLine>
            </>
          ) : ctrl.presentation().inlineCommand ? (
            <TextLine bold color={ui.color('command')}>
              {ctrl.presentation().targetRows.join('\n')}
            </TextLine>
          ) : (
            <TextLine
              bold
              color={
                ctrl.presentation().command
                  ? ui.color('command')
                  : ctrl.presentation().path
                    ? ui.color('path')
                    : undefined
              }
            >
              {ctrl.presentation().path
                ? ctrl.presentation().pathLabel
                : ctrl.presentation().targetRows[0] || ctrl.tr('(empty)', '(trống)')}
            </TextLine>
          )}
          {ctrl.presentation().command ? (
            <TextLine color={ui.color('path')}>
              {`${ctrl.presentation().cwdPrefix}${ctrl.presentation().cwdLabel}`}
            </TextLine>
          ) : null}
          {ctrl.presentation().justificationRows.length ? (
            <TextLine bold>{ctrl.presentation().justificationRows[0]!}</TextLine>
          ) : null}
          {ctrl.presentation().firstArgument ? <TextLine>{ctrl.presentation().firstArgument!}</TextLine> : null}
          {ctrl.presentation().trust ? (
            <TextLine bold>
              {ctrl.tr('Trust only this settings content.', 'Chỉ tin cậy đúng nội dung cấu hình này.')}
            </TextLine>
          ) : null}
          {ctrl.presentation().compactRule ? (
            <TextLine color={muted()}>{ctrl.presentation().compactRule!}</TextLine>
          ) : null}
        </>
      }
      body={
        <DialogBody
          maxRows={Math.max(3, ctrl.size.visibleRows + 1)}
          wheelStep={ctrl.presentation().edit ? 3 : 1}
          active={!ctrl.task.busy()}
        >
          {ctrl.presentation().edit && props.request.diffPreview ? (
            <DiffView
              diff={props.request.diffPreview}
              width={ctrl.width()}
              variant={createsFile(props.request) ? 'new' : 'update'}
            />
          ) : null}
          {ctrl.presentation().extraTarget ? <TextLine>{ctrl.presentation().extraTarget}</TextLine> : null}
          {ctrl.presentation().command && ctrl.presentation().cwdLabel !== ctrl.presentation().cwd ? (
            <TextLine>{`${ctrl.presentation().cwdPrefix}${safeText(ctrl.presentation().cwd)}`}</TextLine>
          ) : null}
          {ctrl.presentation().justificationRows.length > 1 ? (
            <TextLine>{ctrl.presentation().justificationRows.slice(1).join('\n')}</TextLine>
          ) : null}
          {ctrl.presentation().extraArguments ? <TextLine>{ctrl.presentation().extraArguments!}</TextLine> : null}
          {ctrl.presentation().identity ? <TextLine color={muted()}>{ctrl.presentation().target}</TextLine> : null}
          {props.request.subagent ? (
            <TextLine color={muted()}>
              {`${ctrl.tr('Subagent', 'Tác nhân phụ')}: ${props.request.subagent.agentType} · ${props.request.subagent.description}`}
            </TextLine>
          ) : null}
          {ctrl.presentation().trust && ctrl.presentation().reason && !ctrl.presentation().argumentsRaw ? (
            <TextLine color={muted()}>{ctrl.presentation().reason}</TextLine>
          ) : null}
          <Show
            when={ctrl.presentation().compactRule !== ctrl.presentation().alwaysRule && ctrl.presentation().alwaysRule}
          >
            {rule => <TextLine color={muted()}>{rule()}</TextLine>}
          </Show>
          {!ctrl.presentation().trust &&
          ctrl.presentation().reason &&
          ctrl.presentation().justification !== ctrl.presentation().reason &&
          ctrl.presentation().reason !== ctrl.presentation().argumentsRaw ? (
            <TextLine color={muted()}>{ctrl.presentation().reason}</TextLine>
          ) : null}
        </DialogBody>
      }
      options={
        ctrl.amending() ? (
          <>
            <TextLine color={muted()}>
              {ctrl.tr(
                'Tell Cosmew what to do differently (optional)',
                'Góp ý để Cosmew đổi cách làm (không bắt buộc)',
              )}
            </TextLine>
            <TextLine wrap="truncate-end">
              {`❯ ${sliceCursorWindow(ctrl.amendText(), ctrl.amendCursor(), Math.max(4, ctrl.width() - 2))}`}
            </TextLine>
            <ClickableFooterBar isActive={!ctrl.task.busy()} wrap items={ctrl.amendFooterItems()} />
          </>
        ) : (
          <OptionList
            items={optionItems()}
            cursor={ctrl.cursor()}
            onCursorChange={ctrl.setCursor}
            isActive={!ctrl.task.busy()}
            singleLine={ctrl.terse()}
            width={ctrl.width()}
          />
        )
      }
      footer={
        <>
          {ctrl.task.message() ? (
            <TextLine color={color('warning')} wrap="truncate-end">
              {ctrl.task.message()}
            </TextLine>
          ) : null}
          {!ctrl.amending() ? (
            <ClickableFooterBar isActive={!ctrl.task.busy()} wrap items={ctrl.mainFooterItems()} />
          ) : null}
          {ctrl.grantCount() && !ctrl.amending() && !ctrl.compact() ? (
            <ClickableFooterBar isActive={!ctrl.task.busy()} items={ctrl.grantFooterItems()} />
          ) : null}
        </>
      }
    />
  );
}
