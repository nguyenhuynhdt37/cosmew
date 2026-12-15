/** @jsxImportSource @opentui/solid */
import {For, Match, Show, Switch} from 'solid-js';
import {Box, Text} from '../../../ui/primitives/primitives';
import {BreadcrumbBar} from '../../../ui/layout/action-bar';
import {InspectorActions, MasterDetailPane} from '../../../ui/layout/master-detail';
import {KeyHint} from '../../../ui/input/key-hint';
import {Panel} from '../../../ui/layout/panel';
import {TextLine, safeText, wrapText} from '../../../ui/primitives/text-line';
import {sliceCursorWindow} from '../../../ui/input/text-cursor';
import {OptionList} from '../../../ui/input/option-list';
import type {RewindController} from '../use-rewind';

export function RewindCheckpointListView(props: {controller: RewindController}) {
  const c = () => props.controller;
  const tr = (en: string, vi: string) => c().tr(en, vi);

  return (
    <Panel width={c().size.width} title={tr('Rewind', 'Quay lại mốc')}>
      <TextLine>
        {tr(
          'Restore the code and/or conversation to the point before…',
          'Khôi phục mã hoặc cuộc trò chuyện về trước mốc…',
        )}
      </TextLine>
      <Switch
        fallback={
          <MasterDetailPane
            width={Math.max(20, c().size.width - 4)}
            rows={c().effectiveRows()}
            minSplitWidth={88}
            masterRatio={0.48}
            masterMin={42}
            focus={c().focus}
            actions={c().inspectorActions()}
            master={masterWidth => (
              <Box
                flexDirection="column"
                width={masterWidth}
                minWidth={0}
                onMouseScroll={event => {
                  if (!c().task.busy() && !c().confirm() && !c().summaryFocus() && event.scroll) {
                    const delta = event.scroll.direction === 'up' ? -1 : 1;
                    c().setCursor(n => Math.max(0, Math.min(c().rows().length, n + delta)));
                  }
                }}
              >
                <For each={c().visibleRows()}>
                  {(row, index) => (
                    <Box
                      flexDirection="column"
                      onMouseDown={() => {
                        if (!c().task.busy()) c().setCursor(c().first() + index());
                      }}
                    >
                      <Text
                        wrap="truncate-end"
                        color={c().first() + index() === c().at() ? c().ui.color('selected') : undefined}
                      >
                        {`${c().first() + index() === c().at() ? '❯' : ' '} ${row.prompt}`}
                      </Text>
                      <Text wrap="truncate-end" color={c().muted()}>{`    ${row.meta}`}</Text>
                    </Box>
                  )}
                </For>
                <Box
                  onMouseDown={() => {
                    if (!c().task.busy()) c().setCursor(c().max());
                  }}
                >
                  <OptionList
                    width={masterWidth}
                    cursor={c().at() === c().max() ? 0 : -1}
                    isActive={!c().focus.detailFocused()}
                    items={[{id: 'current', label: tr('Current state', 'Trạng thái hiện tại'), numbered: false}]}
                  />
                </Box>
              </Box>
            )}
            detail={detailWidth => {
              const cp = c().checkpoint();
              if (!cp) {
                return (
                  <Box flexDirection="column" width={detailWidth} minWidth={0}>
                    <Text bold color={c().theme.color('accent')}>
                      {tr('Current state', 'Trạng thái hiện tại')}
                    </Text>
                    <TextLine color={c().muted()}>
                      {tr(
                        'Keep working from the latest conversation and workspace state.',
                        'Tiếp tục từ trạng thái hiện tại của cuộc trò chuyện và thư mục.',
                      )}
                    </TextLine>
                  </Box>
                );
              }
              const cpLines = wrapText(safeText(cp.text || cp.prompt || ''), Math.max(16, detailWidth - 2));
              return (
                <Box flexDirection="column" width={detailWidth} minWidth={0}>
                  <Text bold color={c().theme.color('accent')}>
                    Checkpoint preview
                  </Text>
                  <Show when={c().currentRow()}>
                    {r => <TextLine color={c().muted()}>{safeText(r().meta)}</TextLine>}
                  </Show>
                  <Box marginTop={1} flexDirection="column" minWidth={0}>
                    <For each={cpLines.slice(0, 6)}>{line => <TextLine>{line}</TextLine>}</For>
                  </Box>
                  <Show when={(c().currentRow()?.fileLines.length ?? 0) > 0}>
                    <Box marginTop={1} flexDirection="column" minWidth={0}>
                      <TextLine color={c().muted()}>{tr('Files changed:', 'Tệp đã sửa:')}</TextLine>
                      <For each={(c().currentRow()?.fileLines ?? []).slice(0, 6)}>
                        {line => <TextLine color={c().muted()}>{safeText(line)}</TextLine>}
                      </For>
                    </Box>
                  </Show>
                  <Box marginTop={1} flexDirection="column" minWidth={0}>
                    <TextLine color={c().muted()}>
                      {tr(
                        'Shell, MCP and subagent changes are not restored.',
                        'Thao tác của shell, MCP và tác nhân phụ không được khôi phục.',
                      )}
                    </TextLine>
                  </Box>
                  <InspectorActions
                    actions={c().inspectorActions()}
                    focused={c().focus.detailFocused()}
                    cursor={c().focus.actionCursor()}
                    onInvoke={idx => c().focus.invokeAction(idx)}
                  />
                </Box>
              );
            }}
          />
        }
      >
        <Match when={c().summaryFocus()}>
          <BreadcrumbBar
            backLabel="Checkpoints"
            current={tr('Restore options', 'Tùy chọn khôi phục')}
            onBack={c().backToCheckpoints}
            isActive={!c().task.busy()}
            compact={c().size.width < 52}
          />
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
            {sliceCursorWindow(c().instructions(), c().instructionsCursor(), Math.max(4, c().size.width - 4))}
          </TextLine>
        </Match>
      </Switch>
      <Show when={c().task.message()}>{msg => <TextLine color={c().theme.color('warning')}>{msg()}</TextLine>}</Show>
      <Show when={c().task.busy()}>
        <TextLine color={c().muted()}>
          {c().summaryFocus() ? tr('Summarizing…', 'Đang tóm tắt…') : tr('Restoring…', 'Đang khôi phục…')}
        </TextLine>
      </Show>
      <KeyHint
        keys={c().canMainSplit() && c().focus.detailFocused() ? '↑/↓' : 'Enter'}
        label={
          c().summaryFocus()
            ? tr('summarize · Esc back', 'tóm tắt · Esc quay lại')
            : c().canMainSplit() && c().focus.detailFocused()
              ? tr('action · Enter apply · ←/Esc back to list', 'thao tác · Enter áp dụng · ←/Esc về danh sách')
              : tr('review restore options · Esc cancel', 'xem tùy chọn khôi phục · Esc hủy')
        }
      />
    </Panel>
  );
}
