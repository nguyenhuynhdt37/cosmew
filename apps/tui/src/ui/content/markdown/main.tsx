/** @jsxImportSource @opentui/solid */
import {batch, createComputed, createMemo, createSignal, onCleanup, Show, untrack, useContext} from 'solid-js';
import type {Renderable} from '@opentui/core';
import type {Token} from 'marked';
import {Box, Text} from '../../primitives/primitives';
import {rowWithin, ScrollCoordinates, WindowedRows} from '../../primitives/windowed-rows';
import {createMarkdownRows, createMarkdownWindow} from './markdown-window';
import {useTheme} from '../../../contexts/theme';
import {safeText} from '../../primitives/text-line';
import {type MarkdownTailRenderable, markdownTailText, openMarkdownBlock} from './markdown-tail';
import {createMarkdownParser, singleLineBlocks} from './markdown-logic';
import {Blocks} from './blocks';
import {MarkdownComputations, type MarkdownProps, type TailSource} from './types';

export function Markdown(props: MarkdownProps & {tailSource?: TailSource}) {
  const theme = useTheme();
  const {color} = theme;
  const scroll = useContext(ScrollCoordinates);
  const window = scroll && props.tailSource ? createMarkdownWindow() : undefined;
  const projectRows = window && createMarkdownRows();
  const [packed, setPacked] = createSignal(!!window);
  let packedActive = !!window;
  let windowRoot: Renderable | undefined;
  let windowOrigin = 0;
  const updateWindow = (top: number, rows: number, measure: boolean, composing = measure) => {
    if (!window || !windowRoot || windowRoot.isDestroyed) return;
    if (measure) {
      const root = scroll?.content();
      if (root) windowOrigin = rowWithin(windowRoot, root);
    }
    window.viewport(top, rows, windowOrigin, composing);
  };
  if (window && scroll) {
    if (scroll.observe) onCleanup(scroll.observe(updateWindow));
    else
      createComputed(() => {
        scroll.layoutRevision?.();
        updateWindow(scroll.topRow(), scroll.viewRows(), true, false);
      });
  }
  const count = useContext(MarkdownComputations);
  const parse = createMarkdownParser();
  const columns = () => Math.max(1, Math.floor(props.width ?? 80));
  const [sourceOffset, setSourceOffset] = createSignal(0);
  const [tokens, setTokens] = createSignal<Token[]>([], {
    equals: (a, b) => a.length === b.length && a.every((token, index) => token === b[index]),
  });
  const [hasTail, setHasTail] = createSignal(false);
  const [truncated, setTruncated] = createSignal(false);
  let tail: MarkdownTailRenderable | undefined;
  let text = '';
  let source = '';
  let lastOffset = -1;
  let lastWidth = 0;
  let lastStreaming = false;
  let settled: Token[] = [];
  let hadTail = false;
  let tailVisible: boolean | undefined;
  let tailGapRows: number | undefined;
  const paintTail = (visible: boolean, gap: number) => {
    if (!tail || tail.isDestroyed) return;
    if (tailVisible !== visible) {
      tailVisible = visible;
      tail.visible = visible;
    }
    if (tailGapRows !== gap) {
      tailGapRows = gap;
      tail.marginTop = gap;
    }
    if (visible) tail.write(text);
  };
  let packedRows: ReturnType<ReturnType<typeof createMarkdownRows>>;
  let lastTheme = theme.tokens;
  let lastHighlighting = theme.syntaxHighlighting;
  let lastForeground: string | undefined;
  let lastTone: MarkdownProps['tone'];
  const project = (
    next: string,
    offset: number,
    streaming: boolean,
    width: number,
    foreground: string | undefined,
    tone: MarkdownProps['tone'],
  ) => {
    const tokensForTheme = theme.tokens;
    const highlighting = theme.syntaxHighlighting;
    const geometryChanged = lastWidth !== width || lastOffset !== offset;
    const styleChanged =
      lastTheme !== tokensForTheme ||
      lastHighlighting !== highlighting ||
      lastForeground !== foreground ||
      lastTone !== tone;
    if (source === next && !geometryChanged && !styleChanged && lastStreaming === streaming) return true;
    lastTheme = tokensForTheme;
    lastHighlighting = highlighting;
    lastForeground = foreground;
    lastTone = tone;
    source = next;
    lastOffset = offset;
    lastWidth = width;
    lastStreaming = streaming;
    const parsed = parse(source, streaming);
    const open = streaming ? openMarkdownBlock(parsed) : -1;
    const stable =
      open >= 0 &&
      hadTail &&
      open === settled.length &&
      settled.every((token, index) => parsed[index] === token) &&
      source.length <= 262144;
    text = open < 0 ? '' : markdownTailText(parsed[open]!, width);
    let leavingPacked = false;
    if (window && projectRows) {
      const current = stable ? settled : open < 0 ? parsed : parsed.slice(0, open);
      const updateRows = !stable || geometryChanged || styleChanged || !packedRows;
      if (updateRows)
        packedRows = source.length <= 262144 ? projectRows(current, width, theme, foreground, tone) : undefined;
      if (packedRows) {
        settled = current;
        hadTail = open >= 0;
        if (updateRows) window.update(packedRows);
        if (!packedActive) setPacked((packedActive = true));
        const last = settled.findLast(token => token.type !== 'space');
        paintTail(hadTail, hadTail && last && last.type !== 'text' ? 1 : 0);
        return true;
      }
      leavingPacked = packedActive;
    }
    if (!leavingPacked && tail && !tail.isDestroyed && open >= 0) tail.write(text);
    if (leavingPacked || !stable || untrack(sourceOffset) !== offset) {
      settled = open < 0 ? parsed : parsed.slice(0, open);
      hadTail = open >= 0;
      batch(() => {
        setTokens(settled);
        setSourceOffset(offset);
        setHasTail(hadTail);
        setTruncated(source.length > 262144);
        if (leavingPacked) setPacked((packedActive = false));
      });
      return false;
    }
    return true;
  };
  const foreground = () => color(props.tone === 'thinking' ? 'foregroundMuted' : 'foreground');
  let live: {source: string; offset: number} | undefined;
  createComputed(() => {
    count?.('projection');
    const text = props.text;
    const offset = props.sourceOffset ?? 0;
    const streaming = !!props.streaming;
    const width = columns();
    if (!streaming || (live && (live.source === text || live.offset !== offset || !live.source.startsWith(text))))
      live = undefined;
    const prose = foreground();
    const tone = props.tone;
    theme.tokens;
    theme.syntaxHighlighting;
    untrack(() => project(live?.source ?? text, live?.offset ?? offset, streaming, width, prose, tone));
  });
  const stop = props.tailSource?.subscribe((next, offset) => {
    live = {source: next, offset};
    return untrack(() => project(next, offset, true, columns(), foreground(), props.tone));
  });
  if (stop) onCleanup(stop);
  // Token identities from the incremental parser retain their source keys.
  // Locate only the replaced suffix instead of rebuilding a full Map per delta.
  let keyed: Token[] = [];
  let ends: number[] = [];
  let keyOffset: number | undefined;
  let keys = new Map<Token, string>();
  const sourceKeys = createMemo(
    () => {
      const current = tokens();
      const offset = sourceOffset();
      const rawSource = safeText(source.slice(0, 262144));
      if (keyOffset !== offset) {
        keyed = [];
        ends = [];
        keys = new Map();
        keyOffset = offset;
      }
      let first = 0;
      while (first < keyed.length && first < current.length && keyed[first] === current[first]) first++;
      let cursor = ends[first - 1] ?? 0;
      for (let at = first; at < keyed.length; at++) keys.delete(keyed[at]!);
      ends.length = first;
      for (let index = first; index < current.length; index++) {
        const token = current[index]!;
        const at = Math.max(cursor, rawSource.indexOf(token.raw, cursor));
        keys.set(token, `${cursor === 0 ? 'leading' : offset + at}:${token.type}`);
        cursor = at + token.raw.length;
        ends.push(cursor);
      }
      keyed = current;
      return keys;
    },
    undefined,
    {equals: false},
  );
  const rows = createMemo(() => singleLineBlocks(tokens(), columns()));
  const fallbackTailGap = createMemo(() => {
    const previous = tokens().findLast(token => token.type !== 'space');
    return previous && previous.type !== 'text' ? 1 : 0;
  });
  return (
    <Box width={columns()} flexDirection="column" minWidth={0}>
      <Show
        when={packed()}
        fallback={
          <>
            <Show
              when={!!rows()}
              fallback={<Blocks tokens={tokens()} sourceKeys={sourceKeys()} width={columns()} tone={props.tone} />}
            >
              <WindowedRows
                count={rows()!.length}
                render={(first, end) => (
                  <Blocks
                    tokens={rows()!.slice(first(), end())}
                    sourceKeys={sourceKeys()}
                    width={columns()}
                    explicitSpacing
                    tone={props.tone}
                  />
                )}
              />
            </Show>
            <Show when={hasTail()}>
              <cosmew_markdown_tail
                ref={node => {
                  tail = node;
                  node.write(text);
                }}
                width={columns()}
                minHeight={1}
                flexShrink={0}
                marginTop={fallbackTailGap()}
                wrapMode="none"
                fg={color(props.tone === 'thinking' ? 'foregroundMuted' : 'foreground')}
              />
            </Show>
            {truncated() ? <Text>… Markdown truncated at 262144 characters</Text> : null}
          </>
        }
      >
        <box
          width="100%"
          flexShrink={0}
          ref={node => {
            windowRoot = node;
            window!.attachRoot(node);
            node.onSizeChange = () => updateWindow(scroll!.topRow(), scroll!.viewRows(), true);
            updateWindow(scroll!.topRow(), scroll!.viewRows(), true, false);
          }}
        >
          <cosmew_markdown_window
            width="100%"
            position="absolute"
            wrapMode="none"
            ref={node => window!.attachText(node)}
          />
        </box>
        <cosmew_markdown_tail
          ref={node => {
            tail = node;
            tailVisible = tailGapRows = undefined;
            const last = settled.findLast(token => token.type !== 'space');
            paintTail(hadTail, hadTail && last && last.type !== 'text' ? 1 : 0);
          }}
          width={columns()}
          minHeight={1}
          flexShrink={0}
          wrapMode="none"
          fg={foreground()}
        />
      </Show>
    </Box>
  );
}
