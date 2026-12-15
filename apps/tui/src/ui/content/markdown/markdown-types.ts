export interface MarkdownProps {
  /** Absolute source position of a bounded streaming tail, before its prefix. */
  sourceOffset?: number;
  text: string;
  streaming?: boolean;
  width?: number;
  tone?: 'thinking';
}
