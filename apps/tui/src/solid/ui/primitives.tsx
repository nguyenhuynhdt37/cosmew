/** @jsxImportSource @opentui/solid */
import {createTextAttributes, StyledText, type TextChunk, type StyleAttrs, TextRenderable} from '@opentui/core';
import {truncateRuns, wrapTextPreservingSpaces} from '../../ink/ui/text-layout';
import {createContext, createEffect, splitProps, useContext} from 'solid-js';
import {extend} from '@opentui/solid';
import type {BoxProps as NativeBoxProps, TextProps as NativeTextProps, JSX} from '@opentui/solid';

class CosmewText extends TextRenderable {
  static nativeIntegration = {...TextRenderable.nativeIntegration, beforeAfter: true};
}
extend({cosmew_text: CosmewText});
declare module '@opentui/solid' {
  interface OpenTUIComponents {
    cosmew_text: typeof CosmewText;
  }
}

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
  /** Keep Ink's trim:false whitespace behavior for plain TextLine content. */
  preserveWhitespace?: boolean;
  wrap?: 'wrap' | 'truncate' | 'truncate-end' | 'truncate-middle' | 'truncate-start';
}
const InlineText = createContext(false);
export function Text(props: TextProps) {
  const inline = useContext(InlineText);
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
  const attributes = () =>
    createTextAttributes({
      bold: local.bold,
      italic: local.italic,
      underline: local.underline,
      strikethrough: local.strikethrough,
      dim: local.dimColor,
      inverse: local.inverse,
    });
  const spanProps = (): {style: StyleAttrs} => ({
    style: {
      fg: local.color,
      bg: local.backgroundColor,
      bold: local.bold,
      italic: local.italic,
      underline: local.underline,
      strikethrough: local.strikethrough,
      dim: local.dimColor,
      reverse: local.inverse,
    },
  });
  const configure = (node: TextRenderable) => {
    if (typeof local.ref === 'function') local.ref(node);
    const compose = node.onLifecyclePass;
    let previous: string | undefined;
    const clip = () => {
      if (!local.wrap?.startsWith('truncate') && !local.preserveWhitespace) {
        compose?.();
        return;
      }
      compose?.();
      if (node.width <= 1 && rest.width === undefined) return;
      const chunks = node.textNode.toChunks();
      const position = local.wrap === 'truncate-start' ? 'start' : local.wrap === 'truncate-middle' ? 'middle' : 'end';
      const source = chunks.map(chunk => ({text: chunk.text, style: chunk}));
      // Preserve separate logical lines and every native style when clipping.
      const lines: (typeof source)[] = [[]];
      for (const run of source) {
        const segments = run.text.split('\n');
        segments.forEach((text, index) => {
          if (index) lines.push([]);
          lines.at(-1)!.push({text, style: run.style});
        });
      }
      const clipped: TextChunk[] =
        local.preserveWhitespace && !local.wrap?.startsWith('truncate')
          ? [
              {
                ...chunks[0],
                __isChunk: true,
                text: wrapTextPreservingSpaces(chunks.map(chunk => chunk.text).join(''), node.width),
              },
            ]
          : lines.flatMap((line, index) => [
              ...(index ? [{__isChunk: true as const, text: '\n'}] : []),
              ...truncateRuns(line, node.width, position).map(run => ({...run.style!, text: run.text})),
            ]);
      const key = JSON.stringify(clipped);
      if (key !== previous) {
        previous = key;
        node.content = new StyledText(clipped);
      }
    };
    node.onSizeChange = () => {
      clip();
      local.onSizeChange?.call(node);
    };
    createEffect(() => {
      const truncated = local.wrap?.startsWith('truncate') || local.preserveWhitespace;
      node.onLifecyclePass = truncated ? clip : compose;
      node.renderBefore = truncated ? clip : undefined;
    });
  };
  return (
    <InlineText.Provider value={true}>
      {inline ? (
        <span {...spanProps()}>{local.children}</span>
      ) : (
        <cosmew_text
          {...rest}
          ref={configure}
          fg={local.color}
          bg={local.backgroundColor}
          attributes={attributes()}
          wrapMode={rest.wrapMode ?? (local.wrap?.startsWith('truncate') ? 'none' : 'word')}
          truncate={local.wrap?.startsWith('truncate') ?? false}
        >
          {local.children}
        </cosmew_text>
      )}
    </InlineText.Provider>
  );
}
