/** @jsxImportSource @opentui/solid */
import {Markdown} from '../../ui/content/markdown/main';
import {DialogBody, DialogFrame} from '../../ui/dialog/dialog-layout';
import {OptionList} from '../../ui/input/option-list';
import {ClickableFooterBar} from '../../ui/layout/action-bar';
import {TextLine} from '../../ui/primitives/text-line';
import type {PlanApprovalDialogProps} from './types';
import {usePlanApproval} from './use-plan-approval';

export type {PlanApprovalDialogProps} from './types';

/** The host cancels the active turn on Escape; closing a view never grants permission. */
export function PlanApprovalDialog(props: PlanApprovalDialogProps) {
  const vm = usePlanApproval(props);

  return (
    <DialogFrame
      width={vm.size.width}
      header={{title: vm.tr('Ready to code?', 'Bắt đầu triển khai?')}}
      accent={vm.ui.color('rule')}
      ruleGlyph="▔"
      subject={<TextLine bold>{vm.subjectLine()}</TextLine>}
      body={
        <DialogBody maxRows={Math.max(2, vm.size.visibleRows + 2)} active={!vm.task.busy()}>
          <Markdown
            text={vm.proposal()?.plan ?? vm.tr('No plan waiting.', 'Không có kế hoạch nào đang chờ.')}
            width={vm.size.width - 2}
          />
        </DialogBody>
      }
      options={
        <>
          <OptionList
            width={vm.size.width - 2}
            cursor={vm.cursor()}
            onCursorChange={vm.setCursor}
            isActive={!vm.task.busy()}
            singleLine={vm.compact()}
            items={vm.optionItems()}
          />
          {vm.cursor() === 2 ? (
            <TextLine wrap="truncate-end">{vm.activeFeedbackLine()}</TextLine>
          ) : vm.feedback().length > 0 ? (
            <TextLine color={vm.color('foregroundMuted')} wrap="truncate-end">
              {vm.previewFeedbackLine()}
            </TextLine>
          ) : null}
          {vm.task.message() ? (
            <TextLine color={vm.color('warning')} wrap="truncate-end">
              {vm.task.message()}
            </TextLine>
          ) : null}
        </>
      }
      footer={
        <>
          <ClickableFooterBar isActive={!vm.task.busy()} wrap items={vm.primaryFooterItems()} />
          {vm.editingFeedback() ? (
            <ClickableFooterBar isActive={!vm.task.busy()} items={vm.feedbackApproveFooterItems()} />
          ) : null}
          <ClickableFooterBar isActive={!vm.task.busy()} wrap items={vm.editFooterItems()} />
        </>
      }
    />
  );
}
