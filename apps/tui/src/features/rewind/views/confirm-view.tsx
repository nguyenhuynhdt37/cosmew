/** @jsxImportSource @opentui/solid */
import {For, Show} from 'solid-js';
import {Box} from '../../../ui/primitives/primitives';
import {BreadcrumbBar} from '../../../ui/layout/action-bar';
import {DialogBody, DialogFrame} from '../../../ui/dialog/dialog-layout';
import {KeyHint} from '../../../ui/input/key-hint';
import {MasterDetailPane} from '../../../ui/layout/master-detail';
import {Panel} from '../../../ui/layout/panel';
import {TextLine, safeText} from '../../../ui/primitives/text-line';
import {sliceCursorWindow} from '../../../ui/input/text-cursor';
import {OptionList} from '../../../ui/input/option-list';
import type {RewindController} from '../use-rewind';
import {RewindConfirmDetailCard} from './confirm-detail-card';

export function RewindConfirmSplitView(props: {controller: RewindController}) {
  const c = () => props.controller;
  const tr = (en: string, vi: string) => c().tr(en, vi);

  return (
    <Panel width={c().size.width} title={tr('Rewind · Restore options', 'Quay lại mốc · tùy chọn khôi phục')}>
      <BreadcrumbBar
        backLabel="Checkpoints"
        current={tr('Restore options', 'Tùy chọn khôi phục')}
        onBack={c().backToCheckpoints}
        isActive={!c().task.busy()}
        compact={c().size.width < 52}
      />
      <MasterDetailPane
        width={Math.max(20, c().size.width - 4)}
        rows={c().effectiveRows()}
        minSplitWidth={88}
        minSplitRows={18}
        masterRatio={0.5}
        masterMin={42}
        arrowFocus={false}
        master={masterWidth => (
          <Box flexDirection="column" width={masterWidth} minWidth={0}>
            <OptionList
              width={masterWidth}
              cursor={c().scopeCursor()}
              onCursorChange={c().setScopeCursor}
              isActive={!c().task.busy() && !c().summaryFocus()}
              items={c().scopeItems(masterWidth)}
            />
            <Show when={c().summaryFocus()}>
              <Box marginTop={1} flexDirection="column" minWidth={0}>
                <TextLine>
                  {tr(
                    'Summarize from this checkpoint onward into a new conversation.',
                    'Tóm tắt từ mốc này vào cuộc trò chuyện mới.',
                  )}
                </TextLine>
                <TextLine color={c().muted()}>
                  {tr(
                    'Optional focus (leave blank for a general handoff):',
                    'Trọng tâm tùy chọn (để trống để tóm tắt chung):',
                  )}
                </TextLine>
                <TextLine wrap="truncate-end">
                  {sliceCursorWindow(c().instructions(), c().instructionsCursor(), Math.max(4, masterWidth - 2))}
                </TextLine>
              </Box>
            </Show>
          </Box>
        )}
        detail={detailWidth => <RewindConfirmDetailCard controller={c()} width={detailWidth} />}
      />
      <Show when={c().task.message()}>
        {msg => (
          <TextLine color={c().theme.color('warning')} wrap="truncate-end">
            {msg()}
          </TextLine>
        )}
      </Show>
      <Show when={c().task.busy()}>
        <TextLine color={c().muted()}>
          {c().summaryFocus() ? tr('Summarizing…', 'Đang tóm tắt…') : tr('Restoring…', 'Đang khôi phục…')}
        </TextLine>
      </Show>
      <KeyHint
        keys="Enter"
        label={c().summaryFocus() ? tr('summarize · Esc back', 'tóm tắt · Esc quay lại') : 'select · Esc back'}
      />
    </Panel>
  );
}

export function RewindConfirmDialogView(props: {controller: RewindController}) {
  const c = () => props.controller;
  const tr = (en: string, vi: string) => c().tr(en, vi);

  return (
    <DialogFrame
      width={c().size.width}
      header={{title: 'Rewind · Restore options'}}
      subject={
        <>
          <BreadcrumbBar
            backLabel="Checkpoints"
            current={tr('Restore options', 'Tùy chọn khôi phục')}
            onBack={c().backToCheckpoints}
            isActive={!c().task.busy()}
            compact={c().size.width < 52}
          />
          <TextLine bold>{c().checkpointRows()[0] || '(checkpoint)'}</TextLine>
        </>
      }
      body={
        <DialogBody active={!c().task.busy()}>
          {c().checkpointRows().length > 1 ? <TextLine>{c().checkpointRows().slice(1).join('\n')}</TextLine> : null}
          {c().compactConfirm() ? (
            c().currentRow()?.filesSummary ? (
              <TextLine color={c().muted()} wrap="truncate-end">
                {c().currentRow()!.filesSummary}
              </TextLine>
            ) : null
          ) : (
            <For each={c().currentRow()?.fileLines ?? []}>
              {line => (
                <TextLine color={c().muted()} wrap="truncate-end">
                  {safeText(line)}
                </TextLine>
              )}
            </For>
          )}
          <TextLine color={c().muted()}>
            {tr(
              'Shell, MCP and subagent changes are not restored.',
              'Thao tác của shell, MCP và tác nhân phụ không được khôi phục.',
            )}
          </TextLine>
        </DialogBody>
      }
      options={
        <OptionList
          width={c().size.width - 2}
          cursor={c().scopeCursor()}
          onCursorChange={c().setScopeCursor}
          isActive={!c().task.busy()}
          items={c().scopeItems(c().size.width)}
        />
      }
      footer={
        <>
          {c().task.message() ? (
            <TextLine color={c().theme.color('warning')} wrap="truncate-end">
              {c().task.message()}
            </TextLine>
          ) : null}
          {c().task.busy() ? <TextLine color={c().muted()}>Restoring…</TextLine> : null}
          <KeyHint keys="Enter" label="select · Esc back" />
        </>
      }
    />
  );
}
