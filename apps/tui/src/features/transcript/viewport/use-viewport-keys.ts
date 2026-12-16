import type {Accessor} from 'solid-js';
import {createKeybindings} from '../../../contexts/keymap';

export function useViewportKeys(input: {
  active: Accessor<boolean>;
  inline: Accessor<boolean>;
  detailed: Accessor<boolean>;
  activityKeys: Accessor<boolean>;
  viewRows: Accessor<number>;
  move: (delta: number) => void;
  scrollTop: () => void;
  bottom: () => void;
  toggleShowAll: () => void;
  toggleLegend: () => void;
  exitDetailed: () => void;
  openSearch: () => void;
  cycleMatch: (delta: number) => void;
  jumpPrompt: (delta: number) => void;
  openEditor: () => void;
  dumpScrollback: () => void;
  focusActivity: (delta: number) => void;
  toggleFocusedActivity: () => void;
}) {
  createKeybindings(
    {
      Scroll: {
        'scroll:lineUp': () => {
          input.move(-1);
        },
        'scroll:lineDown': () => {
          input.move(1);
        },
        'scroll:pageUp': () => {
          input.move(-Math.max(1, Math.floor(input.viewRows() / 2)));
        },
        'scroll:pageDown': () => {
          input.move(Math.max(1, Math.floor(input.viewRows() / 2)));
        },
        'scroll:top': () => {
          input.scrollTop();
        },
        'scroll:bottom': () => {
          input.bottom();
        },
      },
    },
    {isActive: () => input.active() && !input.inline()},
  );

  createKeybindings(
    {
      Transcript: {
        'scroll:lineUp': () => {
          input.move(-1);
        },
        'scroll:lineDown': () => {
          input.move(1);
        },
        'scroll:halfPageUp': () => {
          input.move(-Math.floor(input.viewRows() / 2));
        },
        'scroll:halfPageDown': () => {
          input.move(Math.floor(input.viewRows() / 2));
        },
        'scroll:fullPageUp': () => {
          input.move(-input.viewRows());
        },
        'scroll:fullPageDown': () => {
          input.move(input.viewRows());
        },
        'scroll:top': () => {
          input.scrollTop();
        },
        'scroll:bottom': () => {
          input.bottom();
        },
        'transcript:toggleShowAll': () => {
          input.toggleShowAll();
        },
        'transcript:help': () => {
          input.toggleLegend();
        },
        // Tiêu thụ xong phím này trước khi khôi phục các listener của trình soạn thảo.
        'transcript:exit': () => {
          queueMicrotask(() => input.exitDetailed());
        },
        'transcript:search': () => {
          input.openSearch();
        },
        'transcript:nextMatch': () => {
          input.cycleMatch(1);
        },
        'transcript:previousMatch': () => {
          input.cycleMatch(-1);
        },
        'transcript:previousPrompt': () => {
          input.jumpPrompt(-1);
        },
        'transcript:nextPrompt': () => {
          input.jumpPrompt(1);
        },
        'transcript:openEditor': () => {
          input.openEditor();
        },
        'transcript:dumpScrollback': () => {
          input.dumpScrollback();
        },
      },
    },
    {isActive: () => input.active() && input.detailed()},
  );

  createKeybindings(
    {
      Transcript: {
        'transcript:focusPrevious': () => {
          input.focusActivity(-1);
        },
        'transcript:focusNext': () => {
          input.focusActivity(1);
        },
        'transcript:toggleItem': () => {
          input.toggleFocusedActivity();
        },
      },
    },
    {isActive: () => input.active() && input.activityKeys()},
  );
}
