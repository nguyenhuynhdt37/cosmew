/** @jsxImportSource @opentui/solid */
import {createMemo} from 'solid-js';
import type {InstalledPluginView, PluginDoctorCheck, PluginDoctorReport} from '@cosmew/contracts';
import {formatPluginDoctorCheck} from '../doctor-copy';
import {pluginDoctorStatus} from '../presentation';
import {useTranslateText, useUiLanguage} from '../../../contexts/ui-language';
import {
  OpenDialogErrorDetails,
  type OpenDialogErrorAction,
  type OpenDialogErrorLine,
} from '../../../ui/dialog/open-dialog-error';
import {safeText} from '../../../ui/primitives/text-line';
import type {OpenDialogStatusNotice} from '../../../ui/dialog/open-dialog';
import type {UiThemeToken} from '../../../ui/tokens/ui-theme';
import {doctorStatusGlyph, doctorStatusTone, formatDoctorQuickFixLabel} from '../model/detail-model';

export function PluginDoctorDialog(props: {
  plugin: InstalledPluginView;
  report: PluginDoctorReport;
  notice?: OpenDialogStatusNotice;
  busy?: boolean;
  width: number;
  embedded?: boolean;
  isActive?: boolean;
  onQuickFix: (check: PluginDoctorCheck) => void;
  onRerun: () => void;
  onClose: () => void;
}) {
  const translate = useTranslateText();
  const {language} = useUiLanguage();
  const issueCount = createMemo(() => props.report.checks.filter(c => c.status !== 'ok').length);

  const summary = createMemo(() => {
    const issues = issueCount();
    if (issues === 0) {
      return translate(
        `All ${props.report.checks.length} health checks passed for ${safeText(props.plugin.id)} v${safeText(props.plugin.version)}.`,
        `${safeText(props.plugin.id)} v${safeText(props.plugin.version)} đạt cả ${props.report.checks.length} mục kiểm tra.`,
      );
    }
    return translate(
      `${issues} ${issues === 1 ? 'issue' : 'issues'} detected for ${safeText(props.plugin.id)} v${safeText(props.plugin.version)} (${props.report.status}).`,
      `Phát hiện ${issues} vấn đề với ${safeText(props.plugin.id)} v${safeText(props.plugin.version)} (${pluginDoctorStatus(props.report.status, translate)}).`,
    );
  });

  const summaryTone = (): UiThemeToken =>
    props.report.status === 'healthy' ? 'success' : props.report.status === 'warning' ? 'warning' : 'error';

  const quickFixEntries = createMemo(() => {
    const out: Array<{check: PluginDoctorCheck; label: string; chord: string}> = [];
    const seen = new Set<string>();
    for (const check of props.report.checks) {
      if (!check.quickFix) continue;
      const label = formatDoctorQuickFixLabel(check, props.plugin, translate);
      if (!label) continue;
      const key = `${check.quickFix}:${check.targetServer ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const chord = out.length === 0 ? 'ctrl+f' : `alt+${out.length + 1}`;
      out.push({check, label, chord});
    }
    return out;
  });

  const lines = createMemo<readonly OpenDialogErrorLine[]>(() => {
    const out: OpenDialogErrorLine[] = [];
    const fixByKey = new Map(
      quickFixEntries().map(entry => [`${entry.check.quickFix}:${entry.check.targetServer ?? ''}`, entry]),
    );
    if (props.notice?.text) {
      const tone: UiThemeToken =
        props.notice.tone === 'error'
          ? 'error'
          : props.notice.tone === 'warning'
            ? 'warning'
            : props.notice.tone === 'success'
              ? 'success'
              : 'accent';
      out.push({text: `${props.notice.busy ? '… ' : ''}${safeText(props.notice.text)}`, tone, bold: true});
      out.push({text: ''});
    }
    for (const check of props.report.checks) {
      out.push({
        text: `${doctorStatusGlyph(check.status)} [${check.kind}] ${safeText(formatPluginDoctorCheck(check, language()))}`,
        tone: doctorStatusTone(check.status),
        bold: check.status !== 'ok',
      });
      if (check.detail) {
        out.push({text: `   ${safeText(check.detail)}`});
      }
      if (check.quickFix) {
        const entry = fixByKey.get(`${check.quickFix}:${check.targetServer ?? ''}`);
        if (entry) {
          out.push({
            text: translate(
              `   → Quick-fix ready in footer (${entry.chord})`,
              `   → Có thao tác sửa nhanh ở cuối (${entry.chord})`,
            ),
            tone: 'accent',
          });
        }
      }
    }
    if (props.report.checks.length === 0) {
      out.push({text: translate('No diagnostic checks reported.', 'Không có kết quả kiểm tra chẩn đoán.')});
    }
    return out;
  });

  const actions = createMemo<readonly OpenDialogErrorAction[]>(() => {
    const list: OpenDialogErrorAction[] = quickFixEntries().map(entry => ({
      id: `fix:${entry.check.id}`,
      title: entry.label,
      keybind: entry.chord,
      chord: entry.chord,
      tone: entry.check.status === 'error' ? 'error' : 'accent',
      disabled: Boolean(props.busy),
      onTrigger: () => props.onQuickFix(entry.check),
    }));
    list.push({
      id: 'rerun',
      title: translate('re-run', 'kiểm tra lại'),
      keybind: 'ctrl+r',
      chord: 'ctrl+r',
      disabled: Boolean(props.busy),
      onTrigger: props.onRerun,
    });
    return list;
  });

  return (
    <OpenDialogErrorDetails
      title={translate(`Doctor · ${safeText(props.plugin.id)}`, `Chẩn đoán · ${safeText(props.plugin.id)}`)}
      subtitle={translate(
        `Status: ${props.report.status} (${props.report.checks.length} checks)`,
        `Trạng thái: ${pluginDoctorStatus(props.report.status, translate)} (${props.report.checks.length} mục kiểm tra)`,
      )}
      summary={summary()}
      summaryTone={summaryTone()}
      lines={lines()}
      actions={actions()}
      width={props.width}
      embedded={props.embedded}
      isActive={props.isActive !== false && !props.busy}
      onClose={props.onClose}
    />
  );
}
