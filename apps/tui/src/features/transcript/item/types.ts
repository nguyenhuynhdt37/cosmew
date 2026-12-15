import type {Accessor} from 'solid-js';
import type {TranscriptItem as Item} from '../model';
import type {itemPresentation} from '../presentation';
import type {TranscriptItemProps} from '../types';
import type {TranscriptTailSource} from '../use-transcript';
import type {TranscriptEntry} from './helpers';

export type {TranscriptItemProps};

export type TailSliceFn = (source: string, active: boolean) => {shown: string; offset: number};

export interface TranscriptEntryRowProps {
  entryKey: string;
  index: Accessor<number>;
  item: Item;
  byKey: Accessor<Map<string, TranscriptEntry>>;
  presentation: Accessor<ReturnType<typeof itemPresentation>>;
  streamingPart: Accessor<number>;
  width: number;
  bodyWidth: number;
  expanded: ReadonlySet<string>;
  focusedId?: string;
  detailed: boolean;
  verbose: boolean;
  animate: boolean;
  tailStream?: TranscriptTailSource;
  searchQuery?: string;
  formatTime: (ms: number) => string;
  stamp: (block: {at?: number}) => string;
  tailSlice: TailSliceFn;
}
