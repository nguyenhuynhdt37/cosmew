/** @jsxImportSource @opentui/solid */
import {createTextAttributes, type StyleAttrs, type TextRenderable} from '@opentui/core';
import {createContext, createMemo, splitProps, useContext} from 'solid-js';
import type {BoxProps as NativeBoxProps, TextProps as NativeTextProps, JSX} from '@opentui/solid';
import {useTheme} from '../../contexts/theme';
import './cosmew-text-renderable';
import {attachTextChunkController, type TextWrapMode} from './text-chunks';
import {safeText} from './text-layout';

export interface BoxProps extends Omit<NativeBoxProps, 'borderStyle'> {
  borderStyle?: NativeBoxProps['borderStyle'] | 'round';
  borderTop?: boolean;
  borderBottom?: boolean;
  borderLeft?: boolean;
  borderRight?: boolean;
}

/** Presentation adapter only: layout and text are native OpenTUI renderables. */
export function Box(props: BoxProps) {
  const [local, rest] = splitProps(props, [
    'borderStyle',
    'borderTop',
    'borderBottom',
    'borderLeft',
    'borderRight',
    'flexDirection',
    'flexShrink',
  ]);
  const border = () =>
    local.borderStyle
      ? (['top', 'bottom', 'left', 'right'] as const).filter(
          side => local[`border${side[0]!.toUpperCase()}${side.slice(1)}` as 'borderTop'] !== false,
        )
      : rest.border;
  return (
    <box
      {...rest}
      flexDirection={local.flexDirection ?? 'row'}
      flexShrink={local.flexShrink ?? 1}
      borderStyle={local.borderStyle === 'round' ? 'rounded' : local.borderStyle}
      border={border()}
    />
  );
}

export interface TextProps extends Omit<NativeTextProps, 'children'> {
  children?: JSX.Element;
  color?: string;
  backgroundColor?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  dimColor?: boolean;
  inverse?: boolean;
  /** Preserve leading and trailing whitespace for all content (enabled by default). */
  preserveWhitespace?: boolean;
  wrap?: TextWrapMode;
}

const InlineText = createContext(false);

export function Text(props: TextProps) {
  const inline = useContext(InlineText);
  const theme = inline ? undefined : useTheme();
  const [local, rest] = splitProps(props, [
    'children',
    'color',
    'backgroundColor',
    'bold',
    'italic',
    'underline',
    'strikethrough',
    'dimColor',
    'inverse',
    'wrap',
    'ref',
    'onSizeChange',
    'preserveWhitespace',
  ]);
  // Also sanitise string children before they reach the native node, so no frame can paint them raw.
  const children = () => {
    const value = local.children;
    if (typeof value === 'string') return safeText(value);
    if (Array.isArray(value)) return value.map(item => (typeof item === 'string' ? safeText(item) : item));
    return value;
  };
  const attributes = () =>
    createTextAttributes({
      bold: local.bold,
      italic: local.italic,
      underline: local.underline,
      strikethrough: local.strikethrough,
      dim: local.dimColor,
      inverse: local.inverse,
    });
  const spanStyle = createMemo<StyleAttrs>(
    () => ({
      fg: local.color,
      bg: local.backgroundColor,
      bold: local.bold,
      italic: local.italic,
      underline: local.underline,
      strikethrough: local.strikethrough,
      dim: local.dimColor,
      reverse: local.inverse,
    }),
    {},
    {
      equals: (left, right) =>
        Object.keys(right).every(key => left[key as keyof StyleAttrs] === right[key as keyof StyleAttrs]),
    },
  );
  const configure = (node: TextRenderable) => {
    if (typeof local.ref === 'function') local.ref(node);
    attachTextChunkController(node, {
      wrap: () => local.wrap,
      preserveWhitespace: () => local.preserveWhitespace,
      hasExplicitWidth: () => rest.width !== undefined,
      onSizeChange: () => local.onSizeChange,
    });
  };
  return (
    <InlineText.Provider value={true}>
      {inline ? (
        <span style={spanStyle()}>{children()}</span>
      ) : (
        <cosmew_text
          {...rest}
          ref={configure}
          fg={local.color ?? rest.fg ?? rest.style?.fg ?? theme?.color('foreground')}
          bg={local.backgroundColor}
          attributes={attributes()}
          wrapMode={rest.wrapMode ?? (local.wrap?.startsWith('truncate') ? 'none' : 'word')}
          truncate={local.wrap?.startsWith('truncate') ?? false}
        >
          {children()}
        </cosmew_text>
      )}
    </InlineText.Provider>
  );
}
