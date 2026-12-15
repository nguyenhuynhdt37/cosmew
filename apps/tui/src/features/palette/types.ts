import type {SlashCommandDef} from '@cosmew/sdk';

export interface CommandPaletteDialogProps {
  width: number;
  busy: boolean;
  onSelect: (command: string) => void;
  onClose: () => void;
  readClipboard?: () => Promise<string | undefined>;
}

export interface PaletteCommandEntry {
  item: SlashCommandDef;
  names: string[];
  title: string;
  search: string;
  searchVi: string;
}

export type TranslateFn = (en: string, vi: string) => string;

export const MAX_QUERY_LENGTH = 512;
export const ALL_CATEGORY = 'All';
