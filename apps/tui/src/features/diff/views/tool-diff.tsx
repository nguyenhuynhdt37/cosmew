/** @jsxImportSource @opentui/solid */
import {createMemo, mergeProps} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {useUiTheme} from '../../../ui/tokens/ui-theme';
import {DiffView} from '../../../ui/content/diff';
import {TextLine} from '../../../ui/primitives/text-line';
import {changeReceipt, diffLanguage} from '../logic';
import {Truncate} from '../truncate';
import type {ToolDiffProps} from '../types';

/** Rows of a created file shown in the transcript before `… +N lines` (reference: `Wrote 60 lines` + 10 rows). */
export const NEW_FILE_PREVIEW_ROWS = 10;
export const UPDATE_PREVIEW_ROWS = 40;

/** The body under `⎿  Added 1 line, removed 1 line`: numbered rows with add/remove backgrounds. */
export function ToolDiff(input: ToolDiffProps) {
  const tr = useTranslateText();
  const props = mergeProps({expanded: false}, input);
  const {color} = useTheme();
  const ui = useUiTheme();
  const receipt = createMemo(() => changeReceipt(props.result));
  const rowWidth = () => Math.max(8, props.width ?? 80);
  return (
    <Box flexDirection="column" width={props.width} minWidth={0}>
      {receipt().partial ? <Text color={color('error')}>Partially applied</Text> : null}
      {receipt().details.map(detail => (
        <TextLine width={props.width}>{detail}</TextLine>
      ))}
      {receipt().changes.map(change => (
        <Box flexDirection="column">
          {receipt().changes.length > 1 ? (
            <TextLine width={props.width} color={ui.color('path')}>{`${change.path} · ${change.action}`}</TextLine>
          ) : null}
          {change.action === 'delete' ? null : (
            <DiffView
              diff={change.diff}
              width={rowWidth()}
              language={diffLanguage(change.path)}
              variant={change.action === 'add' ? 'new' : 'update'}
              windowRows={props.expanded}
              tailLines={props.maxLines === undefined ? 0 : Math.floor(props.maxLines / 2)}
              maxLines={
                props.expanded
                  ? undefined
                  : (props.maxLines ?? (change.action === 'add' ? NEW_FILE_PREVIEW_ROWS : UPDATE_PREVIEW_ROWS))
              }
            />
          )}
        </Box>
      ))}
      {receipt().diagnostics.map(diagnostic => (
        <TextLine color={color('error')} width={props.width}>
          {diagnostic}
        </TextLine>
      ))}
      {!receipt().changes.length ? (
        <Truncate
          text={props.result?.content ?? tr('Proposed change · awaiting result', 'Thay đổi đề xuất · đang chờ kết quả')}
          maxLines={4}
          expanded={props.expanded}
          width={props.width}
        />
      ) : null}
    </Box>
  );
}
