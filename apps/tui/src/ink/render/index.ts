/** Renderer boundary (ADR 0128). Phase 1 always runs Ink, including explicit native selection. */
export {
  Box,
  Text,
  Static,
  measureElement,
  render,
  renderToString,
  useInput,
  usePaste,
  useStdin,
  useStdout,
  useApp,
} from 'ink';
export type {DOMElement, Key, BoxProps, TextProps} from 'ink';
