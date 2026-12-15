/** @jsxImportSource @opentui/solid */
import type {SessionRecord, SessionSummary} from '@cosmew/contracts';
import type {UiLanguage} from '@cosmew/sdk';
import {Show, type JSX} from 'solid-js';
import {useTheme} from '../../../contexts/theme';
import {Box} from '../../../ui/primitives/primitives';
import {BreadcrumbBar, ClickableFooterBar, type FooterActionItem} from '../../../ui/layout/action-bar';
import {MasterDetailPane} from '../../../ui/layout/master-detail';
import {Panel} from '../../../ui/layout/panel';
import {TextLine} from '../../../ui/primitives/text-line';
import type {TranslateFn} from '../types';
import {SessionDetailInspector} from './session-preview';

export interface SessionSubflowCommonProps {
  session: SessionSummary;
  record: SessionRecord | undefined;
  dialogWidth: number | undefined;
  dialogVisibleRows: number | undefined;
  sizeWidth: number;
  sizeVisibleRows: number;
  effectiveRows: number;
  fullScreen: boolean;
  canSubflowSplit: boolean;
  activeSessionId: string | null | undefined;
  waitingSessionId: string | null;
  now: number;
  language: UiLanguage;
  translate: TranslateFn;
  message: string | undefined;
  onBackToSessions: () => void;
}

export function SessionSubflowSplit(props: {
  title: string;
  common: SessionSubflowCommonProps;
  footerItems: readonly FooterActionItem[];
  onClose: () => void;
  showRenameHint?: boolean;
  master: (masterWidth: number) => JSX.Element;
}) {
  const theme = useTheme();
  return (
    <Panel
      title={props.title}
      width={props.common.sizeWidth}
      onClose={props.onClose}
      footer={
        <Box flexDirection="column" minWidth={0}>
          <Show when={props.common.message}>{msg => <TextLine color={theme.color('warning')}>{msg()}</TextLine>}</Show>
          <ClickableFooterBar items={props.footerItems} />
        </Box>
      }
    >
      <Box
        flexDirection="column"
        width="100%"
        minWidth={0}
        flexGrow={props.common.fullScreen ? 1 : undefined}
        minHeight={props.common.fullScreen ? 0 : undefined}
      >
        <Box flexDirection="column" width="100%" minWidth={0} flexShrink={0}>
          <BreadcrumbBar
            backLabel={props.common.translate('Sessions', 'Các phiên')}
            current={props.common.session.title || props.common.session.id}
            onBack={props.common.onBackToSessions}
          />
        </Box>
        <MasterDetailPane
          width={Math.max(20, props.common.sizeWidth - 4)}
          rows={props.common.effectiveRows}
          minSplitWidth={88}
          masterRatio={0.44}
          masterMin={38}
          masterMax={48}
          arrowFocus={false}
          master={masterWidth => props.master(masterWidth)}
          detail={detailWidth => (
            <SessionDetailInspector
              session={props.common.session}
              record={props.common.record}
              detailWidth={detailWidth}
              effectiveRows={props.common.effectiveRows}
              fullScreen={props.common.fullScreen}
              activeSessionId={props.common.activeSessionId}
              waitingSessionId={props.common.waitingSessionId}
              now={props.common.now}
              language={props.common.language}
              translate={props.common.translate}
              mode="target"
              showRenameHint={props.showRenameHint}
            />
          )}
        />
      </Box>
    </Panel>
  );
}
