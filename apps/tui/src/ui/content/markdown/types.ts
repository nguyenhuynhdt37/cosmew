import {createContext} from 'solid-js';
import type {Token} from 'marked';

export interface MarkdownProps {
  /** Absolute source position of a bounded streaming tail, before its prefix. */
  sourceOffset?: number;
  text: string;
  streaming?: boolean;
  width?: number;
  tone?: 'thinking';
}

export type BlockSource = {key: string; read: () => Token | null; write: (token: Token | null) => void};

export interface TailSource {
  subscribe(update: (source: string, offset: number) => boolean): () => void;
}

export const MarkdownComputations = createContext<((key: string) => void) | undefined>(undefined);
