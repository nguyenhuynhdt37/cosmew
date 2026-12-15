import type {Accessor} from 'solid-js';
import {useKeybindings} from '../../../contexts/keymap';

export function usePanelKeys(input: {
  isActive: Accessor<boolean>;
  focused: Accessor<boolean>;
  expanded: Accessor<boolean>;
  fileCount: Accessor<number>;
  listRows: Accessor<number>;
  bodyRows: Accessor<number>;
  maxOffset: Accessor<number>;
  move: (step: number) => void;
  setOffset: (value: number | ((previous: number) => number)) => void;
  setExpanded: (value: boolean | ((previous: boolean) => boolean)) => void;
  changeBase: (direction?: 1 | -1) => void;
  toggleGroup: () => void;
  copyCurrent: () => void;
  collapseToFiles: () => void;
  onBlurOrClose: () => void;
}) {
  useKeybindings(
    {
      DiffPanel: {
        'app:cycleDiffBase': () => {
          input.changeBase();
        },
        'diff:changeBase': () => {
          input.changeBase();
        },
        'diff:scrollUp': stroke => {
          if (!input.focused() && (stroke.alt || (!stroke.ctrl && !stroke.super))) return false;
          input.move(-1);
        },
        'diff:scrollDown': stroke => {
          if (!input.focused() && (stroke.alt || (!stroke.ctrl && !stroke.super))) return false;
          input.move(1);
        },
      },
    },
    {isActive: input.isActive},
  );

  useKeybindings(
    {
      DiffDialog: {
        'diff:toggleGenerated': () => {
          input.toggleGroup();
        },
        'diff:copy': () => {
          input.copyCurrent();
        },
        'diff:previousFile': () => {
          if (input.expanded()) input.setOffset(value => Math.max(0, value - 1));
          else input.move(-1);
        },
        'diff:nextFile': () => {
          if (input.expanded()) input.setOffset(value => Math.min(input.maxOffset(), value + 1));
          else input.move(1);
        },
        'diff:previousSource': () => {
          input.changeBase(-1);
        },
        'diff:nextSource': () => {
          input.changeBase();
        },
        'diff:open': () => {
          input.setExpanded(value => !value);
          input.setOffset(0);
        },
        'diff:back': () => {
          if (input.expanded()) {
            input.collapseToFiles();
            return true;
          }
          input.onBlurOrClose();
          return true;
        },
        'diff:pageUp': () => {
          if (input.expanded())
            input.setOffset(value => Math.max(0, value - Math.max(1, Math.floor(input.bodyRows() / 2))));
          else input.move(-input.listRows());
        },
        'diff:fullPageUp': () => {
          if (input.expanded()) input.setOffset(value => Math.max(0, value - input.bodyRows()));
          else input.move(-input.listRows());
        },
        'diff:pageDown': () => {
          if (input.expanded())
            input.setOffset(value =>
              Math.min(input.maxOffset(), value + Math.max(1, Math.floor(input.bodyRows() / 2))),
            );
          else input.move(input.listRows());
        },
        'diff:fullPageDown': () => {
          if (input.expanded()) input.setOffset(value => Math.min(input.maxOffset(), value + input.bodyRows()));
          else input.move(input.listRows());
        },
        'diff:top': () => {
          if (input.expanded()) input.setOffset(0);
          else input.move(-input.fileCount());
        },
        'diff:bottom': () => {
          if (input.expanded()) input.setOffset(input.maxOffset());
          else input.move(input.fileCount());
        },
      },
    },
    {isActive: () => input.isActive() && input.focused()},
  );
}
