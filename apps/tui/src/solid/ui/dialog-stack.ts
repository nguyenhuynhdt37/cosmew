import {createSignal, type Accessor} from 'solid-js';

export interface DialogStack<TStep> {
  current: Accessor<TStep>;
  stack: Accessor<readonly TStep[]>;
  depth: Accessor<number>;
  canPop: Accessor<boolean>;
  push: (step: TStep) => void;
  pop: () => TStep | undefined;
  replace: (step: TStep) => void;
  reset: (step?: TStep) => void;
  back: (onClose?: () => void) => boolean;
}

/** Manage multi-step dialog navigation with standardized stack and Escape back-navigation semantics. */
export function createDialogStack<TStep>(initialStep: TStep): DialogStack<TStep> {
  const [stack, setStack] = createSignal<readonly TStep[]>([initialStep]);
  const current = () => stack()[stack().length - 1]!;
  const depth = () => stack().length;
  const canPop = () => stack().length > 1;

  const push = (step: TStep) => {
    setStack(prev => [...prev, step]);
  };

  const pop = (): TStep | undefined => {
    const prev = stack();
    if (prev.length <= 1) return undefined;
    const removed = prev[prev.length - 1];
    setStack(prev.slice(0, -1));
    return removed;
  };

  const replace = (step: TStep) => {
    setStack(prev => [...prev.slice(0, -1), step]);
  };

  const reset = (...args: [step?: TStep]) => {
    const next = args.length > 0 && args[0] !== undefined ? args[0] : initialStep;
    setStack([next]);
  };

  const back = (onClose?: () => void): boolean => {
    if (canPop()) {
      pop();
      return true;
    }
    onClose?.();
    return false;
  };

  return {current, stack, depth, canPop, push, pop, replace, reset, back};
}
