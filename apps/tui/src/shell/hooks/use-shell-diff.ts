import {createMemo, createSignal, type Accessor} from 'solid-js';
import type {ModelEvent} from '@cosmew/contracts';
import type {OverlayRouter} from '../../contexts/overlay';
import type {TerminalSize} from '../../contexts/terminal-size';
import {changeReceipt, diffPanelLayout} from '../../features/diff/logic';
import {useDiff} from '../../features/diff/use-diff';
import {diffStats} from '../../ui/content/diff-logic';
import type {ShellDiffController, ShellDiffSummary} from '../types';

export interface ShellDiffOptions {
  terminal: Accessor<TerminalSize>;
  overlay: OverlayRouter;
  isDetailed: () => boolean;
  inlineActive: Accessor<boolean>;
}

export function useShellDiff(options: ShellDiffOptions): ShellDiffController {
  const [diffOpen, setDiffOpen] = createSignal(false);
  const [diffFocused, setDiffFocused] = createSignal(false);
  const diff = useDiff(() => diffOpen());
  const layout = () =>
    diffPanelLayout(options.terminal().columns, diffOpen() && !options.isDetailed() && !options.inlineActive());
  const diffHasFocus = () => diffFocused() && layout().visible && !options.overlay.active && !options.isDetailed();

  const [trackedChanges, setTrackedChanges] = createSignal<ShellDiffSummary>({files: 0, additions: 0, deletions: 0});
  const trackedChangePaths = new Set<string>();
  let autoDiffOpened = false;

  const headerDiffSummary = createMemo<ShellDiffSummary>(() => {
    const report = diff.report();
    if (report.files.length > 0) {
      return {files: report.files.length, additions: report.totalAdditions, deletions: report.totalDeletions};
    }
    return trackedChanges();
  });

  const close = () => {
    setDiffOpen(false);
    setDiffFocused(false);
  };

  const blurIfFocused = () => {
    if (diffHasFocus()) setDiffFocused(false);
  };

  const reset = () => {
    close();
    autoDiffOpened = false;
    trackedChangePaths.clear();
    setTrackedChanges({files: 0, additions: 0, deletions: 0});
  };

  const onModelEvent = (event: ModelEvent) => {
    if (event.type !== 'toolResult') return;
    const receipt = changeReceipt(event.result);
    if (!receipt.changes.length) return;
    let added = 0;
    let removed = 0;
    for (const change of receipt.changes) {
      if (change.path) trackedChangePaths.add(change.path);
      const stats = diffStats(change.diff);
      added += stats.added;
      removed += stats.removed;
    }
    setTrackedChanges(prev => ({
      files: trackedChangePaths.size,
      additions: prev.additions + added,
      deletions: prev.deletions + removed,
    }));
    if (!options.inlineActive() && options.terminal().columns >= 110 && !autoDiffOpened) {
      autoDiffOpened = true;
      setDiffOpen(true);
    }
    void diff.refresh();
  };

  return {
    diff,
    diffOpen,
    setDiffOpen,
    diffFocused,
    setDiffFocused,
    layout,
    diffHasFocus,
    headerDiffSummary,
    close,
    blurIfFocused,
    reset,
    onModelEvent,
  };
}
