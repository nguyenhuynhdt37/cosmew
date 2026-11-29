import type {DiffLine} from './diff-logic';
export interface DiffProps {
  diff: string;
  maxLines?: number;
  expanded?: boolean;
  onToggle?: () => void;
  isActive?: boolean;
  width?: number;
}
type DiffViewInput = {diff: string; lines?: never} | {diff?: never; lines: readonly DiffLine[]};
export type DiffViewProps = DiffViewInput & {
  /** Full row width including the gutter. */
  width: number;
  /**
   * `update`: ` 1 -hello` / ` 1 +HELLO` / ` 2  world` with add/remove backgrounds.
   * `new`: numbered lines of a created file, no sign column and no background.
   */
  variant?: 'update' | 'new';
  /** Logical rows shown before `… +N lines`; every row when omitted. */
  maxLines?: number;
  offset?: number;
  viewportRows?: number;
  onRowCount?: (count: number) => void;
  language?: string;
  showHunks?: boolean;
  foldHint?: boolean;
  tailLines?: number;
  windowRows?: boolean;
};
