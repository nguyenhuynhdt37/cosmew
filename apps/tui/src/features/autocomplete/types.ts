import type {Completion} from './logic';

export interface AutocompleteProps {
  items: readonly Completion[];
  selected?: number;
  query?: string;
  visibleRows?: number;
  width?: number;
  onSelect?: (index: number) => void;
  onAccept?: (index: number) => void;
  onScroll?: (delta: number) => void;
}

export interface AutocompleteRowProps {
  item: Completion;
  index: number;
  active: boolean;
  query: string;
  contentWidth: number;
  nameWidth: number;
  descriptionWidth: number;
  onSelect?: (index: number) => void;
  onAccept?: (index: number) => void;
}
