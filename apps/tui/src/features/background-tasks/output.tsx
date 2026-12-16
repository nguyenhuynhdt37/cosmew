/** @jsxImportSource @opentui/solid */
import {useTranslateText} from '../../contexts/ui-language';
import type {MouseEvent} from '@opentui/core';
import {createMemo, createSignal, For, onCleanup, Show} from 'solid-js';
import {useInputEnabled} from '../../contexts/input-scope';
import {createKeybindings, useBindingLabel} from '../../contexts/keymap';
import {Box, Text} from '../../ui/primitives/primitives';
import {PillBar, type ActionPill} from '../../ui/layout/action-bar';
import {safeText, TextLine, wrapText} from '../../ui/primitives/text-line';
import {markPanelControl} from '../../ui/primitives/panel-controls';

export interface TaskOutputControls {
  follow: () => void;
  top: () => void;
}

function isPrimaryClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.modifiers?.shift && !event.modifiers?.alt && !event.modifiers?.ctrl;
}

/** Đuôi đầu ra trực tiếp có giới hạn. Cuộn thủ công sẽ tạm dừng theo dõi; chạm đáy sẽ bật lại. */
export function TaskOutput(props: {
  text: string;
  width: number;
  visibleRows: number;
  onBack(): void;
  onControls?: (controls: TaskOutputControls | undefined) => void;
}) {
  const enabled = useInputEnabled();
  const tr = useTranslateText();
  const lines = createMemo(() =>
    wrapText(safeText(props.text.slice(-8192)) || tr('(No output yet)', '(Chưa có đầu ra)'), props.width),
  );
  const count = () => Math.max(1, props.visibleRows);
  const max = () => Math.max(0, lines().length - count());
  const [offset, setOffset] = createSignal<number | null>(null);
  const start = () => (offset() === null ? max() : Math.min(offset()!, max()));
  const move = (delta: number) => {
    const next = Math.max(0, Math.min(max(), start() + delta));
    setOffset(next === max() ? null : next);
  };
  const top = () => {
    setOffset(max() ? 0 : null);
  };
  const bottom = () => {
    setOffset(null);
  };
  const page = () => Math.max(1, Math.floor(count() / 2));

  const controls: TaskOutputControls = {follow: bottom, top};
  props.onControls?.(controls);
  onCleanup(() => props.onControls?.(undefined));

  createKeybindings({
    Select: {
      'select:previous': () => {
        move(-1);
      },
      'select:next': () => {
        move(1);
      },
      'select:pageUp': () => {
        move(-page());
      },
      'select:pageDown': () => {
        move(page());
      },
      'select:first': () => {
        top();
      },
      'select:last': () => {
        bottom();
      },
      'select:accept': () => {
        props.onBack();
      },
      'select:cancel': () => {
        props.onBack();
      },
    },
    Scroll: {
      'scroll:lineUp': () => {
        move(-1);
      },
      'scroll:lineDown': () => {
        move(1);
      },
      'scroll:pageUp': () => {
        move(-page());
      },
      'scroll:pageDown': () => {
        move(page());
      },
      'scroll:top': () => {
        top();
      },
      'scroll:bottom': () => {
        bottom();
      },
    },
  });

  const followKey = useBindingLabel('Select', 'select:last');
  const visible = createMemo(() => lines().slice(start(), start() + count()));
  const statusText = () =>
    `${start() + 1}–${Math.min(lines().length, start() + count())}/${lines().length} · ${offset() === null ? tr('following', 'đang theo dõi') : `${followKey()} ${tr('follow', 'theo dõi')}`}`;
  const statusPills = createMemo<ActionPill[]>(() => {
    if (props.width < 30) return [];
    const items: ActionPill[] = [];
    if (start() > 0) {
      items.push({
        id: 'top',
        label: tr('↑ Top', '↑ Lên đầu'),
        onTrigger: top,
      });
    }
    if (offset() !== null) {
      items.push({
        id: 'follow',
        label: tr('⇣ Follow', '⇣ Theo dõi'),
        tone: 'accent',
        onTrigger: bottom,
      });
    }
    return items;
  });

  return (
    <>
      <Box
        flexDirection="column"
        width={props.width}
        minWidth={0}
        onMouseScroll={event => {
          if (enabled() && event.scroll) move(event.scroll.direction === 'up' ? -1 : 1);
        }}
      >
        <For each={visible()}>
          {line => (
            <TextLine width={props.width} wrap="truncate-end">
              {line || ' '}
            </TextLine>
          )}
        </For>
      </Box>
      <Box
        ref={markPanelControl}
        flexDirection="row"
        justifyContent="space-between"
        width={props.width}
        height={1}
        overflow="hidden"
        minWidth={0}
      >
        <Box
          flexShrink={1}
          minWidth={0}
          onMouseDown={event => {
            if (!isPrimaryClick(event) || offset() === null) return;
            event.stopPropagation();
            if (enabled()) bottom();
          }}
        >
          <Text wrap="truncate-end">{safeText(statusText())}</Text>
        </Box>
        <Show when={statusPills().length > 0}>
          <Box flexShrink={0} paddingLeft={1}>
            <PillBar compact={props.width < 38 && statusPills().length > 1} wrap={false} items={statusPills()} />
          </Box>
        </Show>
      </Box>
    </>
  );
}
