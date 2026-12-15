/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {DialogFrame} from '../../../ui/dialog/dialog-layout';
import {OptionList, type OptionItem} from '../../../ui/input/option-list';
import {sliceCursorWindow} from '../../../ui/input/text-cursor';
import {ClickableFooterBar} from '../../../ui/layout/action-bar';
import {Text} from '../../../ui/primitives/primitives';
import {TextLine} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {acceptEditsCopy, vietnamesePermissionChoice} from '../copy';
import {permissionChoiceLabel} from '../logic';
import type {PermissionRequestDialogProps} from '../types';
import {PermissionRequestBody, PermissionRequestSubject} from './subject-view';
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
      subject={<PermissionRequestSubject presentation={ctrl.presentation()} tr={ctrl.tr} />}
      body={
        <PermissionRequestBody
          request={props.request}
          presentation={ctrl.presentation()}
          width={ctrl.width()}
          maxRows={Math.max(3, ctrl.size.visibleRows + 1)}
          active={!ctrl.task.busy()}
          tr={ctrl.tr}
        />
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
