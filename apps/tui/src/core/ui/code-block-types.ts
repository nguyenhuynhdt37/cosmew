export interface CodeBlockProps {
  code: string;
  language?: string;
  lineNumbers?: boolean;
  width?: number;
  foreground?: string;
  /** Show the language name above the code (default); Markdown answers omit it, as the reference does. */
  label?: boolean;
}
