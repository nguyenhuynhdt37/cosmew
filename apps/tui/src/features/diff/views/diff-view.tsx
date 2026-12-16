/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {DiffView} from '../../../ui/content/diff';
import {KeyHint} from '../../../ui/input/key-hint';
import {SectionHeader} from '../../../ui/layout/section-header';
import {Box, Text} from '../../../ui/primitives/primitives';
import {Rule} from '../../../ui/primitives/rule';
import {TextLine} from '../../../ui/primitives/text-line';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {diffLanguage} from '../logic';
import {MouseRow} from '../mouse';
import type {DiffProps} from '../types';
import {DiffFileHeader} from './diff-header';
import {DiffFileList} from './file-list';
import {useDiffView} from '../hooks/use-diff-view';

/** Khung xem /diff workspace; host sở hữu clipboard và vòng đời overlay. */
export function Diff(input: DiffProps) {
  const {color} = useTheme();
  const ui = useUiTheme();
  const view = useDiffView(input);

  return (
    <Box width={view.props.width} minWidth={0} flexDirection="column">
      {view.props.showHeader ? (
        <MouseRow isActive={view.props.isActive} onHighlight={() => view.goSource(1)}>
          <Box width={view.dialogWidth()} flexDirection="column" minWidth={0}>
            <SectionHeader
              title={`/diff · ${view.layer()}`}
              extra={
                <Text color={color('foregroundMuted')} wrap="truncate-end">
                  {` ${view.files().length} ${view.tr('files', 'tệp')} `}
                  <Text color={color('diffAdded')}>{`+${view.additions()}`}</Text>{' '}
                  <Text color={color('diffRemoved')}>{`-${view.deletions()}`}</Text>
                  {view.props.report.truncated ? view.tr(' · bounded', ' · đã giới hạn') : ''}
                </Text>
              }
            />
          </Box>
        </MouseRow>
      ) : null}
      <Show
        when={view.isSideBySide()}
        fallback={
          <>
            <Show when={!view.expanded()}>
              <DiffFileList
                group={{...view.group(), onToggle: view.toggleGroup}}
                files={view.files()}
                selected={view.selected()}
                rows={view.props.listRows}
                width={view.dialogWidth()}
                isActive={view.props.isActive}
                onMove={view.goFile}
                onSelect={at => {
                  view.setIndex(at);
                  view.setOffset(0);
                }}
              />
            </Show>
            <Show
              when={view.file()}
              fallback={
                <TextLine width={view.props.width}>
                  {view.props.report.message ??
                    (view.props.report.gitAvailable
                      ? view.tr('No changes in this view', 'Không có thay đổi trong mục này')
                      : `${view.tr('Workspace diff unavailable', 'Không thể xem thay đổi trong thư mục')} (${view.props.report.state ?? 'unknown'})`)}
                </TextLine>
              }
            >
              {current => (
                <>
                  <Rule width={view.dialogWidth()} />
                  <DiffFileHeader
                    file={current()}
                    selectedIndex={view.selected()}
                    totalFiles={view.files().length}
                    onToggle={view.toggleExpandedFromClick}
                  />
                  <Box ref={view.mouse} flexDirection="column">
                    <DiffView
                      lines={view.diffRows()}
                      width={view.dialogWidth()}
                      offset={view.offset()}
                      viewportRows={view.props.maxLines}
                      onRowCount={view.setPhysicalRows}
                      showHunks
                      language={diffLanguage(current().path)}
                    />
                    <Show when={!current().lines.length}>
                      <Text>{view.tr('Empty or binary diff', 'Diff rỗng hoặc là tệp nhị phân')}</Text>
                    </Show>
                  </Box>
                </>
              )}
            </Show>
          </>
        }
      >
        <Box flexDirection="row" columnGap={1} width={view.dialogWidth()} minWidth={0}>
          <Box flexDirection="column" width={view.listWidth()} minWidth={0} flexShrink={0}>
            <DiffFileList
              group={{...view.group(), onToggle: view.toggleGroup}}
              files={view.files()}
              selected={view.selected()}
              rows={view.props.listRows}
              width={view.listWidth()}
              isActive={view.props.isActive}
              onMove={view.goFile}
              onSelect={at => {
                view.setIndex(at);
                view.setOffset(0);
              }}
            />
          </Box>
          <Box
            flexDirection="column"
            width={view.rightBoxWidth()}
            minWidth={0}
            flexShrink={0}
            paddingLeft={1}
            borderLeft
            borderTop={false}
            borderBottom={false}
            borderRight={false}
            borderStyle="single"
            borderColor={ui.color('dim')}
          >
            <Show when={view.file()}>
              {current => (
                <>
                  <DiffFileHeader
                    file={current()}
                    selectedIndex={view.selected()}
                    totalFiles={view.files().length}
                    onToggle={view.toggleExpandedFromClick}
                  />
                  <Rule width={view.diffWidth()} />
                  <Box ref={view.mouse} flexDirection="column" width={view.diffWidth()} minWidth={0}>
                    <DiffView
                      lines={view.diffRows()}
                      width={view.diffWidth()}
                      offset={view.offset()}
                      viewportRows={view.props.maxLines}
                      onRowCount={view.setPhysicalRows}
                      showHunks
                      language={diffLanguage(current().path)}
                    />
                    <Show when={!current().lines.length}>
                      <Text>{view.tr('Empty or binary diff', 'Diff rỗng hoặc là tệp nhị phân')}</Text>
                    </Show>
                  </Box>
                </>
              )}
            </Show>
          </Box>
        </Box>
      </Show>
      {view.props.showFooter ? (
        <Box width={view.props.width} overflow="hidden" flexShrink={0}>
          <KeyHint
            keys={view.fileKeys()}
            label={`${view.expanded() ? 'scroll' : 'files'} · ${view.sourceKeys()} source · ${view.openKeys()} open · ${view.backKeys()} back · ${view.pageKeys()} scroll`}
          />
        </Box>
      ) : null}
    </Box>
  );
}
