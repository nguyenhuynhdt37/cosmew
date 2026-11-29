/** @jsxImportSource @opentui/solid */
import {createTextAttributes, StyledText, type TextChunk, type StyleAttrs, TextRenderable, Yoga} from '@opentui/core';
import {stringCells, truncateRuns} from '../../core/ui/text-layout';
import {wrapStyledText} from './wrap-styled-text';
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
  /** Keep Ink's trim:false whitespace behavior for all content (enabled by default). */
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
    // Measure the source, rather than the soft-broken paint buffer. Native word
    // wrapping omits boundary spaces from its intrinsic width; retaining them
    // here keeps flex layout and later reflows consistent with Ink.
    let measuredWidth: number | undefined;
    // Native measurement may acknowledge dirty flags before paint. Track source
    // mutation independently so measuring never hides a text/style update.
    let sourceRevision = 0;
    const requestText = node.textNode.requestRender.bind(node.textNode);
    node.textNode.requestRender = () => {
      sourceRevision++;
      requestText();
    };
    node.setMeasureProvider((width, widthMode) => {
      if (widthMode === Yoga.MeasureMode.Exactly) measuredWidth = Math.ceil(width);
      const chunks = node.textNode.toChunks();
      const text = chunks.map(chunk => chunk.text).join('');
      if (!text) return {width: 0, height: 0};
      const dimensions = (source: string) => {
        const lines = source.split('\n');
        return {width: lines.reduce((max, line) => Math.max(max, stringCells(line)), 0), height: lines.length};
      };
      const natural = dimensions(text);
      if (widthMode === Yoga.MeasureMode.Undefined || natural.width <= width || width <= 0) return natural;
      if (local.wrap?.startsWith('truncate')) return {width, height: natural.height};
      return dimensions(
        wrapStyledText(chunks, width)
          .map(chunk => chunk.text)
          .join(''),
      );
    });
    const compose = node.onLifecyclePass;
    let previous: TextChunk[] = [];
    let previousWidth = -1;
    let paintedRevision = -1;
    let previousWrap: TextProps['wrap'];
    let previousWhitespace: boolean | undefined;
    const clip = () => {
      if (!local.wrap?.startsWith('truncate') && local.preserveWhitespace === false) {
        compose?.();
        return;
      }
      const dirty = paintedRevision !== sourceRevision;
      compose?.();
      if (
        !dirty &&
        previousWidth === node.width &&
        previousWrap === local.wrap &&
        previousWhitespace === local.preserveWhitespace
      )
        return;
      paintedRevision = sourceRevision;
      previousWidth = node.width;
      previousWrap = local.wrap;
      previousWhitespace = local.preserveWhitespace;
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
      // Yoga rounds Ink's fractional text widths upward, while native boxes
      // round them to the nearest cell. Preserve the measured text extent.
      const wrapWidth =
        measuredWidth !== undefined && measuredWidth >= node.width && measuredWidth <= node.width + 1
          ? measuredWidth
          : node.width;
      const clipped: TextChunk[] =
        local.preserveWhitespace !== false && !local.wrap?.startsWith('truncate')
          ? wrapStyledText(chunks, wrapWidth)
          : lines.flatMap((line, index) => [
              ...(index ? [{__isChunk: true as const, text: '\n'}] : []),
              ...truncateRuns(line, node.width, position).map(run => ({...run.style!, text: run.text})),
            ]);
      const same =
        clipped.length === previous.length &&
        clipped.every((chunk, at) => {
          const prior = previous[at]!;
          return (
            chunk.text === prior.text &&
            chunk.attributes === prior.attributes &&
            (chunk.fg === prior.fg || !!chunk.fg?.equals(prior.fg)) &&
            (chunk.bg === prior.bg || !!chunk.bg?.equals(prior.bg)) &&
            chunk.link?.url === prior.link?.url
          );
        });
      if (!same) {
        previous = clipped;
        node.content = new StyledText(clipped);
      }
    };
    node.onSizeChange = () => {
      clip();
      local.onSizeChange?.call(node);
    };
    createEffect(() => {
      const truncated = local.wrap?.startsWith('truncate') || local.preserveWhitespace !== false;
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
