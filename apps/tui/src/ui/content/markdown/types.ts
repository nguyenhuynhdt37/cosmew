import {createContext} from 'solid-js';
import type {Token} from 'marked';
export type {MarkdownProps} from './markdown-types';

export type BlockSource = {key: string; read: () => Token | null; write: (token: Token | null) => void};

export interface TailSource {
  subscribe(update: (source: string, offset: number) => boolean): () => void;
}

export const MarkdownComputations = createContext<((key: string) => void) | undefined>(undefined);
