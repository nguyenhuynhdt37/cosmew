/** @jsxImportSource @opentui/solid */
import {useTheme} from '../../../contexts/theme';
import {DiffView} from '../../../ui/content/diff';
import {ClickableFooterBar} from '../../../ui/layout/action-bar';
import {SectionHeader} from '../../../ui/layout/section-header';
import {Box, Text} from '../../../ui/primitives/primitives';
import {TextLine} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {DIFF_BASE_LABELS, diffLanguage} from '../logic';
import type {DiffSidePanelProps} from '../types';
import {isPrimaryClick} from '../views/diff-header';
import {DiffFileList} from '../views/file-list';
import {formatPanelPair} from './helpers';
import {useDiffPanel} from './use-diff-panel';

/** Read-only current workspace pane. It never presents staged/unstaged layers as comparison bases. */
export function DiffSidePanel(input: DiffSidePanelProps) {
  const {color} = useTheme();
  const ui = useUiTheme();
  const panel = useDiffPanel(input);

  return (
    <Box
      width={panel.props.width}
      height={panel.rows()}
      flexShrink={0}
      backgroundColor={ui.color('panel')}
      overflow="hidden"
      onMouseDown={event => {
        if (panel.inputEnabled() && isPrimaryClick(event)) panel.props.onFocus?.();
      }}
    >
      <Box width={1} flexDirection="column" flexShrink={0}>
        <Text>{Array(panel.rows()).fill('│').join('\n')}</Text>
      </Box>
      <Box width={panel.inner()} flexDirection="column" flexShrink={0}>
        <SectionHeader
          title={
            panel.props.focused ? panel.tr('Diff · Focused', 'Thay đổi · đang chọn') : panel.tr('Diff', 'Thay đổi')
          }
          extra={
            <Box
              flexShrink={0}
              onMouseDown={event => {
                if (!isPrimaryClick(event)) return;
                if (!panel.props.onClose) return;
                event.stopPropagation();
                if (panel.inputEnabled()) panel.props.onClose();
              }}
            >
              <Text color={ui.color('dim')}>✕</Text>
            </Box>
          }
        />
        <Box
          flexShrink={0}
          onMouseDown={event => {
            if (!isPrimaryClick(event)) return;
            event.stopPropagation();
            if (panel.inputEnabled()) panel.changeBase(1);
          }}
        >
          <TextLine width={panel.inner()} wrap="truncate-end">
            {formatPanelPair(
              `${panel.props.report.files.length} ${panel.props.report.files.length === 1 ? 'file' : 'files'} changed +${panel.props.report.totalAdditions} -${panel.props.report.totalDeletions}`,
              `source: ${DIFF_BASE_LABELS[panel.props.report.base ?? 'session']} ▾`,
              panel.inner(),
            )}
          </TextLine>
        </Box>
        <Text> </Text>
        {!panel.expanded() ? (
          <DiffFileList
            group={{...panel.group(), onToggle: panel.toggleGroup}}
            files={panel.files()}
            selected={panel.selected()}
            rows={panel.listRows()}
            width={panel.inner()}
            isActive={panel.props.isActive}
            onMove={panel.move}
            onSelect={at => {
              panel.setIndex(at);
              panel.setOffset(0);
              panel.props.onFocus?.();
            }}
          />
        ) : null}
        <Text> </Text>
        <Text color={ui.color('dim')}>{'─'.repeat(panel.inner())}</Text>
        <Box
          flexShrink={0}
          width={panel.inner()}
          onMouseDown={event => {
            if (!isPrimaryClick(event)) return;
            event.stopPropagation();
            if (panel.inputEnabled()) panel.toggleExpanded(true);
          }}
        >
          <Text wrap="truncate-end">
            <Text bold>{panel.fileHeaderLeft()}</Text>
            {panel.fileStatus() ? <Text color={color(panel.fileStatusToken())}>{panel.fileStatus()}</Text> : null}
          </Text>
        </Box>
        <Text color={ui.color('dim')}>{'─'.repeat(panel.inner())}</Text>
        <Box
          flexDirection="column"
          flexGrow={1}
          flexBasis={0}
          flexShrink={1}
          minHeight={0}
          overflow="hidden"
          ref={panel.mouse}
        >
          <Box flexDirection="column" flexShrink={0}>
            {panel.file() ? (
              panel.file()!.binary ? (
                <TextLine width={panel.inner()}>Binary diff unavailable</TextLine>
              ) : panel.file()!.lines.length ? (
                <DiffView
                  lines={panel.diffRows()}
                  width={panel.inner()}
                  offset={panel.offset()}
                  viewportRows={panel.bodyRows()}
                  onRowCount={panel.setPhysicalRows}
                  showHunks
                  language={diffLanguage(panel.file()!.path)}
                />
              ) : (
                <TextLine width={panel.inner()}>Empty diff</TextLine>
              )
            ) : (
              <TextLine width={panel.inner()}>
                {panel.props.report.message ??
                  (panel.props.report.gitAvailable
                    ? panel.tr('No changes', 'Không có thay đổi')
                    : panel.tr('Workspace diff unavailable', 'Không thể xem thay đổi trong thư mục'))}
              </TextLine>
            )}
            {panel.file()?.truncated || panel.props.report.truncated ? (
              <TextLine width={panel.inner()}>Diff truncated by workspace snapshot</TextLine>
            ) : null}
          </Box>
        </Box>
        {panel.noticeLines().length ? (
          <Box width={panel.inner()} flexDirection="column" flexShrink={0}>
            {panel.noticeLines().map(line => (
              <Text wrap="truncate-end" color={ui.color('dim')}>
                {line}
              </Text>
            ))}
          </Box>
        ) : null}
        <Box width={panel.inner()} height={1} overflow="hidden" flexShrink={0}>
          <ClickableFooterBar items={panel.footerRows()[0]} isActive={panel.props.isActive} />
        </Box>
        <Box width={panel.inner()} height={1} overflow="hidden" flexShrink={0}>
          <ClickableFooterBar items={panel.footerRows()[1]} isActive={panel.props.isActive} />
        </Box>
      </Box>
    </Box>
  );
}
