/** @jsxImportSource @opentui/solid */
import {Show} from 'solid-js';
import type {MouseEvent} from '@opentui/core';
import {useInputEnabled} from '../../contexts/input-scope';
import {Box} from '../../ui/primitives/primitives';
import {TextLine} from '../../ui/primitives/text-line';
import type {ShellController} from '../types';

function isPrimaryClick(event: MouseEvent): boolean {
  return (
    (event.button === undefined || event.button === 0) &&
    !event.modifiers?.shift &&
    !event.modifiers?.alt &&
    !event.modifiers?.ctrl
  );
}

export function ShellSelectionBanner(props: {controller: ShellController}) {
  const columns = () => props.controller.terminal().columns;
  const pad = () => (columns() >= 4 ? 2 : 0);
  return (
    <Box width={columns()} paddingLeft={pad()} flexShrink={0}>
      <TextLine width={Math.max(1, columns() - pad())} wrap="truncate-end" color={props.controller.theme.color('info')}>
        {`ℹ ${props.controller.chrome.selectionMessage()}`}
      </TextLine>
    </Box>
  );
}

export function DetailedOverlayBanner(props: {controller: ShellController}) {
  const inputEnabled = useInputEnabled();
  return (
    <Box flexDirection="column" width={props.controller.terminal().columns}>
      <Show when={props.controller.overlay.active}>
        <TextLine
          width={props.controller.terminal().columns}
          wrap="truncate-end"
          color={props.controller.theme.color('warning')}
          onMouseDown={event => {
            if (!inputEnabled() || !isPrimaryClick(event)) return;
            event.stopPropagation();
            props.controller.detail.setDetailed(false);
          }}
        >
          {/^(permission|question|plan):/.test(props.controller.overlay.active?.id ?? '')
            ? '⏸ Decision pending — press Esc or ctrl+o to return to prompt'
            : '⏸ Dialog open — press Esc or ctrl+o to return to dialog'}
        </TextLine>
      </Show>
      <Show when={props.controller.textSelection()}>
        <TextLine
          width={props.controller.terminal().columns}
          wrap="truncate-end"
          color={props.controller.theme.color('info')}
        >
          {`ℹ ${props.controller.chrome.selectionMessage()}`}
        </TextLine>
      </Show>
    </Box>
  );
}
