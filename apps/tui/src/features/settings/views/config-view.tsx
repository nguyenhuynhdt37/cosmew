/** @jsxImportSource @opentui/solid */
import {For, Show, type JSX} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box, Text} from '../../../ui/primitives/primitives';
import {InspectorActions, MasterDetailPane} from '../../../ui/layout/master-detail';
import {ListPicker} from '../../../ui/input/list-picker';
import {StudioMetaGrid, StudioProblemCard, StudioSection, type StudioMetaRow} from '../../../ui/layout/studio-chrome';
import {safeText, TextLine, wrapText} from '../../../ui/primitives/text-line';
import {useDialogBodyRows} from '../../../ui/dialog/dialog-layout';
import type {SettingsState} from '../hooks/use-settings';

function ConfigBody(props: {compact: boolean; fullScreen?: boolean; children: (rows: () => number) => JSX.Element}) {
  const available = useDialogBodyRows();
  // Leave room for the search box, section group headers, and list continuation markers.
  const rows = () => {
    const budget = available();
    if (props.fullScreen) {
      return Math.max(1, budget - (props.compact ? 4 : 7));
    }
    return Math.max(1, Math.min(24, budget - (props.compact ? 4 : 8)));
  };
  return (
    <Box
      flexDirection="column"
      width="100%"
      minWidth={0}
      flexGrow={props.fullScreen ? 1 : undefined}
      minHeight={props.fullScreen ? 0 : undefined}
      maxHeight={available()}
      overflow="hidden"
    >
      {props.children(rows)}
    </Box>
  );
}

function UntrustedCard(props: {state: SettingsState; cardWidth: number; sectionGap: number}) {
  return (
    <Show when={props.state.untrusted().count > 0}>
      <Box marginTop={props.sectionGap} flexDirection="column" minWidth={0}>
        <StudioProblemCard
          title={props.state.copy('Untrusted repository settings')}
          explanation={
            props.state.vietnamese()
              ? `Đang bỏ qua ${props.state.untrustedScopes()} cho đến khi bạn duyệt mã băm SHA-256.`
              : `Untrusted ${props.state.untrusted().scopes.join(', ')} ignored until approved by SHA-256 hash.`
          }
          quickFixLabel={props.state.copy('review in /permissions')}
          onQuickFix={() => {
            if (!props.state.task.busy()) props.state.onNavigate('permissions');
          }}
          isActive={!props.state.task.busy()}
          width={props.cardWidth}
        />
      </Box>
    </Show>
  );
}

export function SettingsConfigView(props: {state: SettingsState}) {
  const theme = useTheme();
  const muted = () => theme.color('foregroundMuted');

  return (
    <ConfigBody compact={props.state.narrow()} fullScreen={props.state.fullScreen()}>
      {room => (
        <MasterDetailPane
          width={Math.max(20, props.state.size.width - 2)}
          rows={props.state.totalRows()}
          minSplitWidth={props.state.fullScreen() ? 92 : Number.MAX_SAFE_INTEGER}
          masterRatio={0.54}
          masterMin={48}
          masterMax={66}
          arrowFocus={false}
          focus={props.state.configSplit() ? props.state.focus : undefined}
          actions={props.state.configActions()}
          master={(_masterWidth, isSplit) => (
            <ListPicker
              settingsKeys
              keepDescriptions
              isActive={!isSplit || !props.state.focus.detailFocused()}
              items={props.state.configPickerItems()}
              placeholder={props.state.copy('Search settings…')}
              visibleRows={room()}
              cursor={props.state.cursor()}
              onCursorChange={props.state.setCursor}
              onHighlight={item => {
                props.state.setActiveSection(item.section);
                props.state.setHighlightedIndex(Number(item.id));
              }}
              hint={false}
              onSelect={item => props.state.activate(Number(item.id))}
              onStep={(item, delta) => props.state.step(Number(item.id), delta)}
            />
          )}
          detail={detailWidth => {
            const row = props.state.highlightedRow();
            const cardWidth = Math.max(16, detailWidth - 2);
            const sectionGap = props.state.totalRows() >= 34 ? 1 : 0;
            if (!row) {
              return (
                <Box flexDirection="column" width={detailWidth} minWidth={0}>
                  <TextLine color={muted()}>
                    {props.state.copy('Select a setting to view details and adjust its value.')}
                  </TextLine>
                  <UntrustedCard state={props.state} cardWidth={cardWidth} sectionGap={sectionGap} />
                </Box>
              );
            }
            const control = props.state.describeControl(row);
            const detailRows: StudioMetaRow[] = [
              {
                label: props.state.copy('Value'),
                value: safeText(props.state.rowValue(row)),
                tone: props.state.metaValueTone(row),
              },
              {label: props.state.copy('Section'), value: props.state.copy(row.section)},
              {label: props.state.copy('Scope'), value: props.state.rowScope(row)},
              {label: props.state.copy('Control'), value: control.label, tone: control.tone},
            ];
            return (
              <Box flexDirection="column" width={detailWidth} minWidth={0}>
                <Text bold color={theme.color('accent')} wrap="truncate-end">
                  {safeText(props.state.copy(row.label))}
                </Text>
                <StudioSection
                  title={props.state.copy('Setting details')}
                  width={detailWidth}
                  divider
                  marginTop={sectionGap}
                >
                  <StudioMetaGrid width={detailWidth} rows={detailRows} />
                </StudioSection>
                <StudioSection title={props.state.copy('Description')} width={detailWidth} marginTop={sectionGap}>
                  <For each={wrapText(safeText(props.state.rowDescription(row)), cardWidth)}>
                    {line => <TextLine>{line}</TextLine>}
                  </For>
                  <Show when={row.disabled}>
                    {reason => (
                      <Box marginTop={sectionGap} minWidth={0}>
                        <TextLine
                          color={theme.color('warning')}
                        >{`⚠ ${safeText(props.state.copy(reason()))}`}</TextLine>
                      </Box>
                    )}
                  </Show>
                </StudioSection>
                <UntrustedCard state={props.state} cardWidth={cardWidth} sectionGap={sectionGap} />
                <InspectorActions
                  actions={props.state.configActions()}
                  focused={props.state.focus.detailFocused()}
                  cursor={props.state.focus.actionCursor()}
                  onInvoke={idx => props.state.focus.invokeAction(idx)}
                  arrowHint={false}
                />
              </Box>
            );
          }}
        />
      )}
    </ConfigBody>
  );
}
