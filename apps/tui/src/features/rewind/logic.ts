import type {CheckpointView} from '@cosmew/contracts';
import {formatRelativeAge} from '../welcome/hero/logic';

export interface RewindRow {
  id: string;
  prompt: string;
  detail: string;
  time: string;
  meta: string;
  filesSummary: string;
  fileLines: string[];
}

/** Chỉ các checkpoint bền vững của SDK mới chọn được; lịch sử tin nhắn không phải bằng chứng khôi phục. */
export function rewindRows(checkpoints: readonly CheckpointView[]): RewindRow[] {
  return checkpoints.map(checkpoint => {
    const time = checkpoint.createdAt ? formatRelativeAge(checkpoint.createdAt) : '';
    const detail = !checkpoint.restorable
      ? '⚠ No code restore'
      : checkpoint.fileChanges.length
        ? checkpoint.fileChanges.map(file => `${file.path} +${file.additions} -${file.deletions}`).join(' · ')
        : 'No code changes';
    const fileCount = checkpoint.fileChanges.length || checkpoint.files;
    const filesLabel = fileCount > 0 ? `${fileCount} ${fileCount === 1 ? 'file' : 'files'}` : '';
    // Giữ chi tiết một tệp trần khi không có mốc thời gian để snapshot fixture cũ vẫn ổn định.
    const meta =
      !time && checkpoint.fileChanges.length === 1 ? detail : [time, filesLabel, detail].filter(Boolean).join(' · ');
    const filesSummary = !checkpoint.restorable
      ? '⚠ Code restore unavailable for this checkpoint.'
      : checkpoint.fileChanges.length
        ? `${filesLabel}: ${checkpoint.fileChanges.map(file => `${file.path} +${file.additions}/-${file.deletions}`).join(', ')}`
        : fileCount > 0
          ? `${filesLabel} affected.`
          : 'No code changes in this checkpoint.';
    const fileLines = !checkpoint.restorable
      ? ['⚠ Code restore unavailable for this checkpoint.']
      : checkpoint.fileChanges.length
        ? checkpoint.fileChanges.map(file => `  ${file.path} +${file.additions}/-${file.deletions}`)
        : fileCount > 0
          ? [`  ${filesLabel} affected.`]
          : ['No code changes in this checkpoint.'];
    return {
      id: checkpoint.id,
      prompt: (checkpoint.text || checkpoint.prompt).trim().replace(/\s+/g, ' ').slice(0, 110),
      detail,
      time,
      meta,
      filesSummary,
      fileLines,
    };
  });
}
