/** @jsxImportSource @opentui/solid */
import {Show, createMemo, createSignal} from 'solid-js';
import type {WorkspaceDiffBase} from '@cosmew/sdk';
import {useInputEnabled} from '../../contexts/input-scope';
import {useKeybindings} from '../../contexts/keymap';
import {useTerminalSize} from '../../contexts/terminal-size';
import {useTheme} from '../../contexts/theme';
import {useTranslateText} from '../../contexts/ui-language';
import {Box, Text} from '../../ui/primitives/primitives';
import {useUiTheme} from '../../ui/tokens/ui-theme';
import {ClickableFooterBar, type ActionPill, type FooterActionItem} from '../../ui/layout/action-bar';
import {DialogFrame, LiveDialog, useDialogRows} from '../../ui/dialog/dialog-layout';
import {DIFF_LAYERS, type DiffLayer, resolveNextDiffBase, workspaceUnifiedDiff, wrapDiffNotice} from './logic';
import {copyDiffText} from './copy';
import type {DiffControllerActions, DiffDialogProps} from './types';
import {useDiff} from './use-diff';
import {isPrimaryClick} from './views/diff-header';
import {DiffDialogBody} from './views/dialog-body';
import {buildDiffDialogFooterItems} from './views/dialog-footer';
import {DiffDialogSubject} from './views/dialog-subject';

/** Full-width workspace diff dialog for narrow terminals (< 110 columns) and standalone wide views. */
export function DiffDialog(props: DiffDialogProps) {
  const tr = useTranslateText();
  const terminal = useTerminalSize();
  const parentRows = useDialogRows();
  const {color} = useTheme();
  const ui = useUiTheme();
  const inputEnabled = useInputEnabled();
  const diff = useDiff(true, props.initialBase ?? 'uncommitted');
  const [expanded, setExpanded] = createSignal(false);
  const [layer, setLayer] = createSignal<DiffLayer>('all');
  const [requestedBase, setRequestedBase] = createSignal<WorkspaceDiffBase>(props.initialBase ?? 'uncommitted');
  const [baseNotice, setBaseNotice] = createSignal<string>();
  const [diffActions, setDiffActions] = createSignal<DiffControllerActions>();

  const dialogRows = () => parentRows() ?? (terminal().rows > 0 ? terminal().rows : 24);
  const dialogWidth = () => Math.max(1, Math.min(props.width, terminal().columns || props.width));
  const innerWidth = () => Math.max(1, dialogWidth() - 2);
  const effectiveBase = () => diff.report().base ?? requestedBase();
  const noticeLines = createMemo(() => wrapDiffNotice(baseNotice(), innerWidth()));
  const filteredFiles = createMemo(() =>
    diff.report().files.filter(item => layer() === 'all' || item.layer === layer()),
  );
  const hasSelectedFile = () => diffActions()?.hasFile() ?? filteredFiles().length > 0;

  const selectLayer = (next: DiffLayer) => {
    setLayer(next);
    diffActions()?.resetSelection();
  };
  const changeBase = (direction: 1 | -1 = 1) => {
    const resolution = resolveNextDiffBase({...diff.report(), base: effectiveBase()}, direction, true);
    setBaseNotice(resolution.notice);
    if (!resolution.base) return;
    setRequestedBase(resolution.base);
    diffActions()?.resetSelection();
    void diff.refresh(resolution.base);
  };
  const cycleLayer = (step = 1) => {
    selectLayer(DIFF_LAYERS[(DIFF_LAYERS.indexOf(layer()) + step + DIFF_LAYERS.length) % DIFF_LAYERS.length]!);
  };

  // Register outer DiffDialog/DiffPanel handlers before rendering <Diff> so expanded detail Escape runs first.
  useKeybindings({
    DiffDialog: {
      'diff:back': () => {
        props.onClose?.();
        return true;
      },
    },
    DiffPanel: {
      'app:cycleDiffBase': () => {
        changeBase(1);
      },
      'diff:changeBase': () => {
        changeBase(1);
      },
    },
  });

  const handleCopy = (text: string) => {
    void copyDiffText(
      text,
      props.onCopy,
      () => props.onNotice?.(tr('Copied diff to clipboard.', 'Đã sao chép thay đổi.')),
      () => props.onNotice?.(tr('Clipboard unavailable.', 'Không thể dùng bảng nhớ tạm.')),
    );
  };
  const handleCopyCurrent = () => {
    const actions = diffActions();
    if (actions) {
      actions.copyCurrent();
      return;
    }
    const first = filteredFiles()[0];
    if (first) handleCopy(`${first.path}\n${workspaceUnifiedDiff(first)}`);
  };
  const handleRefresh = () => {
    setBaseNotice(undefined);
    void diff.refresh();
  };
  const toggleExpanded = () => {
    if (!expanded() && !hasSelectedFile()) return;
    setExpanded(value => !value);
  };

  const layerPills = createMemo<ActionPill[]>(() =>
    DIFF_LAYERS.map(target => ({
      id: target,
      label: target,
      active: layer() === target,
      onTrigger: () => {
        selectLayer(target);
      },
    })),
  );

  const actionPills = createMemo<ActionPill[]>(() => [
    {id: 'copy', label: tr('Copy', 'Sao chép'), disabled: !hasSelectedFile(), onTrigger: handleCopyCurrent},
    {id: 'refresh', label: tr('Refresh', 'Làm mới'), onTrigger: handleRefresh},
    {
      id: 'toggle-full',
      label: expanded() ? tr('Files', 'Tệp') : tr('Full', 'Xem hết'),
      disabled: !expanded() && !hasSelectedFile(),
      onTrigger: toggleExpanded,
    },
  ]);

  const footerItems = createMemo<FooterActionItem[]>(() =>
    buildDiffDialogFooterItems({
      width: innerWidth(),
      expanded: expanded(),
      canCopy: hasSelectedFile(),
      tr,
      onCopy: handleCopyCurrent,
      onRefresh: handleRefresh,
      onChangeBase: () => changeBase(1),
      onOpenFull: () => {
        if (!hasSelectedFile()) return;
        setExpanded(true);
      },
      onBackToFiles: () => {
        setExpanded(false);
      },
      onClose: props.onClose,
    }),
  );

  return (
    <LiveDialog rows={dialogRows()}>
      <DialogFrame
        width={dialogWidth()}
        header={{title: tr('Diff', 'Thay đổi')}}
        headerExtra={
          <Box columnGap={1} flexShrink={0}>
            <Text color={color('foregroundMuted')} wrap="truncate-end">
              {`${diff.report().files.length} ${tr(diff.report().files.length === 1 ? 'file' : 'files', 'tệp')} `}
              <Text color={color('diffAdded')}>{`+${diff.report().totalAdditions}`}</Text>{' '}
              <Text color={color('diffRemoved')}>{`-${diff.report().totalDeletions}`}</Text>
              {diff.report().truncated ? tr(' · bounded', ' · đã giới hạn') : ''}
            </Text>
            <Show when={props.onClose}>
              <Box
                flexShrink={0}
                onMouseDown={event => {
                  if (!isPrimaryClick(event)) return;
                  event.stopPropagation();
                  if (inputEnabled()) props.onClose?.();
                }}
              >
                <Text color={ui.color('dim')}>✕</Text>
              </Box>
            </Show>
          </Box>
        }
        subject={
          <DiffDialogSubject
            innerWidth={innerWidth()}
            layer={layer()}
            effectiveBase={effectiveBase()}
            layerPills={layerPills()}
            actionPills={actionPills()}
            noticeLines={noticeLines()}
            inputEnabled={inputEnabled()}
            onCycleLayer={() => cycleLayer(1)}
            onChangeBase={() => changeBase(1)}
          />
        }
        body={
          <DiffDialogBody
            report={diff.report()}
            width={innerWidth()}
            dialogWidth={dialogWidth()}
            expanded={expanded()}
            onExpandedChange={setExpanded}
            layer={layer()}
            onLayerChange={setLayer}
            onRefresh={handleRefresh}
            onCopy={handleCopy}
            onActions={setDiffActions}
          />
        }
        footer={
          <Box width={innerWidth()} height={1} overflow="hidden" flexShrink={0}>
            <ClickableFooterBar items={footerItems()} />
          </Box>
        }
      />
    </LiveDialog>
  );
}
