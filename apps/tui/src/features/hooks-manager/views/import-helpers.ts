import type {HookImportSource} from '@cosmew/contracts';
import {safeText} from '../../../ui/primitives/text-layout';
import {englishHookText, type HookText} from '../copy';
import type {ImportCandidateRow} from '../types';
import {shortHookPath} from '../configured-helpers';
import {formatDefinitionSummary} from './templates-helpers';

export function isRowUntrusted(row: ImportCandidateRow): boolean {
  return Boolean(row.candidate.untrustedWorkspace || row.source.untrustedWorkspace);
}

export function buildImportDetailLines(
  row: ImportCandidateRow | undefined,
  sources: readonly HookImportSource[],
  includeWorkspace: boolean,
  t: HookText = englishHookText,
): readonly string[] {
  if (!row) {
    const problems = sources.flatMap(src => src.problems.map(p => `${src.label}: ${p}`));
    const lines = [
      t(
        'Scans hooks from Claude Code (~/.claude/settings.json), Codex (~/.codex/hooks.json), and Cursor.',
        'Quét hook của Claude Code (~/.claude/settings.json), Codex (~/.codex/hooks.json) và Cursor.',
      ),
      includeWorkspace
        ? t(
            '⚠ Untrusted workspace scan enabled — verify every command before importing.',
            '⚠ Đang quét không gian làm việc chưa được tin cậy. Hãy kiểm tra từng lệnh trước khi nhập.',
          )
        : t(
            'Press Ctrl+W to opt-in to scanning workspace .claude/settings.json (untrusted), or Ctrl+R to rescan.',
            'Nhấn Ctrl+W để quét .claude/settings.json chưa được tin cậy, hoặc Ctrl+R để quét lại.',
          ),
    ];
    if (problems.length > 0) lines.push(`⚠ ${safeText(problems[0]!)}`);
    return lines.slice(0, 3);
  }

  const c = row.candidate;
  const preview = formatDefinitionSummary(c.definition, t);
  const untrusted = isRowUntrusted(row);
  const lines: string[] = [
    `${preview.label}: ${safeText(preview.body)}`,
    [
      t(
        `Source: ${safeText(row.source.label)} (${shortHookPath(row.source.path)})`,
        `Nguồn: ${safeText(row.source.label)} (${shortHookPath(row.source.path)})`,
      ),
      t(
        `Matcher: ${c.matcher ? safeText(c.matcher) : 'all'}`,
        `Quy tắc khớp: ${c.matcher ? safeText(c.matcher) : 'tất cả'}`,
      ),
      c.alreadyConfigured ? t('Already configured', 'Đã cấu hình') : 'New',
      ...(c.flags.length ? [c.flags.join(', ')] : []),
    ].join(' · '),
  ];
  if (untrusted) {
    lines.push(
      t(
        '⚠ Untrusted workspace hook — verify carefully; Local scope keeps SHA-256 trust gate.',
        '⚠ Hook từ không gian làm việc chưa được tin cậy. Hãy kiểm tra kỹ. Phạm vi cục bộ vẫn yêu cầu duyệt mã băm SHA-256.',
      ),
    );
  } else if (row.source.problems.length > 0) {
    lines.push(`⚠ ${safeText(row.source.problems[0]!)}`);
  } else {
    lines.push(
      t(
        'Press Enter to pick User or Local scope and import immediately.',
        'Nhấn Enter để chọn phạm vi người dùng hoặc cục bộ và nhập hook.',
      ),
    );
  }
  return lines.slice(0, 3);
}
