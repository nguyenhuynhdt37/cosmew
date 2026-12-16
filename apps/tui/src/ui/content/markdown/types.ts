import {createContext} from 'solid-js';
import type {Token} from 'marked';

export interface MarkdownProps {
  /** Vị trí nguồn tuyệt đối của phần đuôi streaming có giới hạn, trước tiền tố của nó. */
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
