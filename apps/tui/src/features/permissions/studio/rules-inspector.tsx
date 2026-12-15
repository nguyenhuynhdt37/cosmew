/** @jsxImportSource @opentui/solid */
import {Show, createMemo} from 'solid-js';
import type {PermissionSettingsSnapshot} from '@cosmew/contracts';
import {useTheme} from '../../../contexts/theme';
import {useTranslateText} from '../../../contexts/ui-language';
import {Box, Text} from '../../../ui/primitives/primitives';
import {InspectorActions, type InspectorActionItem} from '../../../ui/layout/master-detail';
import {
  StudioMetaGrid,
  StudioProblemCard,
  StudioSection,
  type StudioMetaRow,
  type StudioOverviewTone,
} from '../../../ui/layout/studio-chrome';
import {TextLine, safeText, truncatePath} from '../../../ui/primitives/text-line';
import type {RuleCounts} from '../types';
import {getEffectLabel, getScopeLabel, parseRuleItemId} from './rules-list-model';

export interface RulesInspectorProps {
  highlight: string;
  snapshot: PermissionSettingsSnapshot;
  counts: RuleCounts;
  untrustedExplanation: string;
  detailWidth: number;
  effectiveRows: number;
  actions: readonly InspectorActionItem[];
  detailFocused: boolean;
  actionCursor: number;
  quickFixActive: boolean;
  onInvokeAction: (index: number) => void;
  onOpenModeTrust: () => void;
}

export function RulesInspector(props: RulesInspectorProps) {
  const {color} = useTheme();
  const tr = useTranslateText();

  const cardWidth = () => Math.max(16, props.detailWidth - 2);
  const spacious = () => props.effectiveRows >= 34;
  const sectionGap = () => (spacious() ? 1 : 0);

  const parsedRule = createMemo(() => (props.highlight === 'add' ? null : parseRuleItemId(props.highlight)));

  const overviewRows = createMemo<StudioMetaRow[]>(() => [
    {
      label: tr('Precedence', 'Thứ tự ưu tiên'),
      value: tr('Deny > Ask > Allow > Mode', 'Từ chối > Hỏi > Cho phép > Chế độ'),
    },
    {
      label: tr('Allow / Ask / Deny', 'Cho phép / Hỏi / Từ chối'),
      value: tr(
        `${props.counts.allow} allow · ${props.counts.ask} ask · ${props.counts.deny} deny`,
        `${props.counts.allow} cho phép · ${props.counts.ask} hỏi · ${props.counts.deny} từ chối`,
      ),
      tone: 'info',
    },
    {label: tr('Layers', 'Mức cấu hình'), value: tr('local > project > user', 'cục bộ > dự án > người dùng')},
  ]);

  const ruleDetail = createMemo(() => {
    const parsed = parsedRule();
    if (!parsed) return null;
    const file = props.snapshot.files.find(f => f.scope === parsed.scope);
    const effectTone: StudioOverviewTone =
      parsed.effect === 'deny' ? 'error' : parsed.effect === 'ask' ? 'warning' : 'success';
    const rows: StudioMetaRow[] = [
      {
        label: tr('Effect', 'Hiệu lực'),
        value: safeText(getEffectLabel(parsed.effect, tr) ?? parsed.effect ?? ''),
        tone: effectTone,
      },
      {label: tr('Pattern', 'Mẫu'), value: safeText(parsed.rule || props.highlight || '')},
      {label: tr('Layer', 'Mức cấu hình'), value: safeText(parsed.scope ? getScopeLabel(parsed.scope, tr) : '')},
      {
        label: tr('Trust', 'Tin cậy'),
        value: file
          ? file.trusted
            ? tr('Trusted settings layer', 'Cấu hình được tin cậy')
            : tr('Untrusted repository layer (ignored)', 'Cấu hình trong kho mã chưa được tin cậy (bị bỏ qua)')
          : tr('Unknown', 'Chưa rõ'),
        tone: file ? (file.trusted ? 'success' : 'warning') : 'foregroundMuted',
      },
      ...(file?.path
        ? [{label: tr('File', 'Tệp'), value: truncatePath(safeText(file.path), Math.max(12, props.detailWidth - 12))}]
        : []),
    ];
    return {parsed, file, effectTone, rows};
  });

  const renderUntrustedCard = () => (
    <Show when={props.snapshot.pendingTrust.length > 0}>
      <Box marginTop={sectionGap()} flexDirection="column" minWidth={0}>
        <StudioProblemCard
          title={tr('Untrusted repository settings', 'Cấu hình kho mã chưa được tin cậy')}
          explanation={props.untrustedExplanation}
          quickFixLabel={tr('open Mode & Trust', 'mở Chế độ và tin cậy')}
          onQuickFix={props.onOpenModeTrust}
          isActive={props.quickFixActive}
          width={cardWidth()}
        />
      </Box>
    </Show>
  );

  return (
    <Show
      when={ruleDetail()}
      fallback={
        <Box flexDirection="column" width={props.detailWidth} minWidth={0}>
          <Text bold color={color('accent')} wrap="truncate-end">
            {tr('Create a permission rule', 'Tạo quy tắc quyền')}
          </Text>
          <StudioSection
            title={tr('Rule overview', 'Tổng quan quy tắc')}
            width={props.detailWidth}
            divider
            marginTop={sectionGap()}
          >
            <StudioMetaGrid width={props.detailWidth} rows={overviewRows()} />
          </StudioSection>
          <StudioSection title={tr('Pattern syntax', 'Cú pháp mẫu')} width={props.detailWidth} marginTop={sectionGap()}>
            <Show
              when={spacious()}
              fallback={
                <>
                  <TextLine>Bash(npm test:*) · Read(./src/**)</TextLine>
                  <TextLine>Edit(./src/**) · WebFetch(domain:x)</TextLine>
                  <TextLine>WebSearch · mcp__server__tool</TextLine>
                </>
              }
            >
              <TextLine>
                {tr('Bash(npm test:*) — prefix match shell commands', 'Bash(npm test:*) — khớp tiền tố lệnh shell')}
              </TextLine>
              <TextLine>
                {tr('Read(./src/**) — read files matching glob', 'Read(./src/**) — đọc tệp khớp mẫu glob')}
              </TextLine>
              <TextLine>
                {tr('Edit(./src/**) — edit/write files matching glob', 'Edit(./src/**) — sửa/ghi tệp khớp mẫu glob')}
              </TextLine>
              <TextLine>
                {tr('WebFetch(domain:x) — specific web domain', 'WebFetch(domain:x) — tên miền cụ thể')}
              </TextLine>
              <TextLine>{tr('WebSearch — web search queries', 'WebSearch — truy vấn tìm kiếm trên web')}</TextLine>
              <TextLine>
                {tr('mcp__server__tool — MCP tool or whole server', 'mcp__server__tool — công cụ MCP hoặc cả máy chủ')}
              </TextLine>
            </Show>
          </StudioSection>
          {renderUntrustedCard()}
          <InspectorActions
            actions={props.actions}
            focused={props.detailFocused}
            cursor={props.actionCursor}
            onInvoke={props.onInvokeAction}
            arrowHint={false}
          />
        </Box>
      }
    >
      {detail => (
        <Box flexDirection="column" width={props.detailWidth} minWidth={0}>
          <Text bold color={color(detail().effectTone)} wrap="truncate-end">
            {tr(
              `[${getEffectLabel(detail().parsed.effect, tr) ?? detail().parsed.effect}] Rule`,
              `Quy tắc ${getEffectLabel(detail().parsed.effect, tr) ?? detail().parsed.effect}`,
            )}
          </Text>
          <StudioSection
            title={tr('Rule details', 'Chi tiết quy tắc')}
            width={props.detailWidth}
            divider
            marginTop={sectionGap()}
          >
            <StudioMetaGrid width={props.detailWidth} rows={detail().rows} />
          </StudioSection>
          <Show when={detail().file && !detail().file!.trusted && props.snapshot.pendingTrust.length === 0}>
            <Box marginTop={sectionGap()} flexDirection="column" minWidth={0}>
              <StudioProblemCard
                title={tr(
                  `Untrusted ${detail().parsed.scope} settings`,
                  `Cấu hình ${getScopeLabel(detail().parsed.scope, tr)} chưa được tin cậy`,
                )}
                explanation={tr(
                  'Repository settings layer is ignored until you explicitly approve its exact SHA-256 content.',
                  'Cosmew bỏ qua cấu hình kho mã cho đến khi bạn duyệt đúng nội dung theo mã SHA-256.',
                )}
                quickFixLabel={tr('open Mode & Trust', 'mở Chế độ và tin cậy')}
                onQuickFix={props.onOpenModeTrust}
                isActive={props.quickFixActive}
                width={cardWidth()}
              />
            </Box>
          </Show>
          {renderUntrustedCard()}
          <InspectorActions
            actions={props.actions}
            focused={props.detailFocused}
            cursor={props.actionCursor}
            onInvoke={props.onInvokeAction}
            arrowHint={false}
          />
        </Box>
      )}
    </Show>
  );
}
