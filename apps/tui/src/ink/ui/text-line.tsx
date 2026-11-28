/** @jsxImportSource react */
import type {ReactNode} from 'react';
import {Box, Text, type TextProps} from '../render';
import {useTheme} from '../theme';
import {safeText, RESULT_PREFIX} from './text-layout';
export * from './text-layout';
export interface TextLineProps extends Omit<TextProps, 'children'> {
  children: string;
  width?: number;
}
/** Ink owns grapheme/cell measurement and ANSI-aware wrapping (string-width/wrap-ansi). */
export function TextLine({children, width, ...props}: TextLineProps) {
  return (
    <Box width={width === undefined ? undefined : Math.max(1, width)} minWidth={0}>
      <Text {...props} wrap={props.wrap ?? 'wrap'}>
        {safeText(children)}
      </Text>
    </Box>
  );
}

export interface ResultLineProps {
  children: ReactNode;
  width?: number;
}
/** `  ⎿  ` connector with a hanging body: wrapped lines stay aligned under the first character. */
export function ResultLine({children, width}: ResultLineProps) {
  const {color} = useTheme();
  return (
    <Box width={width} minWidth={0}>
      <Text color={color('foregroundMuted')}>{RESULT_PREFIX}</Text>
      <Box flexGrow={1} flexShrink={1} minWidth={0} flexDirection="column">
        {children}
      </Box>
    </Box>
  );
}
