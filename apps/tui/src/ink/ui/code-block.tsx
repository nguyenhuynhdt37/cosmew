/** @jsxImportSource react */
import {Box, Text} from '../render';
import {memo, useMemo} from 'react';
import {useTheme} from '../theme';
import {highlightedCode} from './code-highlight';
import {safeText} from './text-line';
export interface CodeBlockProps {
  code: string;
  language?: string;
  lineNumbers?: boolean;
  width?: number;
  foreground?: string;
  /** Show the language name above the code (default); Markdown answers omit it, as the reference does. */
  label?: boolean;
}
export const CodeBlock = memo(function CodeBlock({
  code,
  language,
  lineNumbers = false,
  width,
  foreground,
  label = true,
}: CodeBlockProps) {
  const theme = useTheme();
  const source = useMemo(() => safeText(code.slice(0, 262144)), [code]);
  const lang = safeText(language ?? '').split(/\s/)[0] ?? '';
  const lexer = lang.toLowerCase();
  const rendered = useHighlightedCode(source, ['sh', 'zsh', 'shell'].includes(lexer) ? 'bash' : lexer);
  const lines = useMemo(() => rendered.split('\n'), [rendered]);
  const digits = String(lines.length).length;
  return (
    <Box flexDirection="column" width={width} minWidth={0}>
      {lang && label ? <Text color={theme.color('foregroundMuted')}>{lang}</Text> : null}
      {lines.map((line, index) => (
        <Box key={index} minWidth={0}>
          {lineNumbers ? (
            <Text color={theme.color('foregroundSubtle')}>{String(index + 1).padStart(digits)} │ </Text>
          ) : null}
          <Box minWidth={0} flexShrink={1}>
            <Text wrap="wrap" color={foreground}>
              {line || ' '}
            </Text>
          </Box>
        </Box>
      ))}
      {code.length > 262144 ? <Text>… code truncated at 262144 characters</Text> : null}
    </Box>
  );
});

/** Shared bounded highlighter; callers only invoke it for visible source rows. */
export function useHighlightedCode(source: string, lang: string) {
  const theme = useTheme();
  return useMemo(
    () => highlightedCode(source, lang, theme),
    [source, lang, theme.colors, theme.syntaxHighlighting, theme.tokens, theme.engine.colorCapability],
  );
}
