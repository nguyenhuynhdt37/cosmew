import {createKeybindings as useKeybindings, useKeymap} from '../../contexts/keymap';
import type {ModelPickerEntry} from './logic';
import type {EffortTarget, ModelsStudioTab} from './types';

export function useModelsKeybindings(params: {
  isMainActive: () => boolean;
  isRefreshActive: () => boolean;
  isEmptyRecent: () => boolean;
  effortTarget: () => EffortTarget | null;
  chosenEffort: () => string;
  isBusy: () => boolean;
  highlightedEntry: () => ModelPickerEntry | undefined;
  onStepEffort: (step: 1 | -1) => void;
  onApplySessionOnly: (entry: ModelPickerEntry) => void;
  onToggleShowAll: () => void;
  onToggleStudioTab: () => void;
  onSelectStudioTab: (next: ModelsStudioTab) => void;
  onApplyEffortSessionOnly: (target: EffortTarget, effort: string) => void;
  onRefresh: () => void;
  onOpenManual: () => void;
  onOpenEffortPicker: (entry: ModelPickerEntry) => void;
}) {
  useKeybindings(
    {
      ModelPicker: {
        'modelPicker:decreaseEffort': () => {
          params.onStepEffort(-1);
        },
        'modelPicker:increaseEffort': () => {
          params.onStepEffort(1);
        },
        'modelPicker:sessionOnly': () => {
          const entry = params.highlightedEntry();
          if (entry && entry.kind !== 'disconnected' && entry.accountId && entry.modelId) {
            params.onApplySessionOnly(entry);
          }
        },
        'modelPicker:showAll': () => {
          params.onToggleShowAll();
        },
      },
      Tabs: {
        'tabs:next': stroke => {
          if (stroke.key === 'right') return false;
          params.onToggleStudioTab();
        },
        'tabs:previous': stroke => {
          if (stroke.key === 'left') return false;
          params.onToggleStudioTab();
        },
      },
    },
    {isActive: params.isMainActive},
  );

  useKeybindings(
    {
      Select: {
        'select:accept': () => {
          params.onSelectStudioTab('all');
        },
      },
    },
    {isActive: () => params.isMainActive() && params.isEmptyRecent()},
  );

  useKeybindings(
    {
      ModelPicker: {
        'modelPicker:sessionOnly': () => {
          const target = params.effortTarget();
          if (target && params.chosenEffort() !== 'back') {
            params.onApplyEffortSessionOnly(target, params.chosenEffort());
          }
        },
      },
    },
    {isActive: () => !!params.effortTarget() && !params.isBusy()},
  );

  useKeymap({history: params.onRefresh}, {isActive: params.isRefreshActive});

  useKeybindings(
    {},
    {
      isActive: params.isMainActive,
      onKey: (ch, key) => {
        if (key.eventType === 'release') return;
        if (key.ctrl && ch === 'a') {
          params.onOpenManual();
          return true;
        }
        if (key.ctrl && ch === 'e') {
          const entry = params.highlightedEntry();
          if (entry && entry.kind !== 'disconnected' && entry.accountId && entry.model) {
            params.onOpenEffortPicker(entry);
            return true;
          }
        }
      },
    },
  );
}
