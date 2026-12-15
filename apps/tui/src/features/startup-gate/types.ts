import type {useOnboarding} from '../onboarding/main';

export interface StartupGateOptions {
  detachOnExit?: boolean;
  onReady(): void;
  onExit(): void;
}

export interface StartupGateState {
  readonly onboarding: ReturnType<typeof useOnboarding>;
  readonly progress: string;
  readonly error: string;
  readonly showTrust: boolean;
  readonly index: number;
  readonly setIndex: (next: number) => void;
  readonly confirm: (target?: number) => void;
  readonly canGoBack: boolean;
  readonly back: () => boolean;
  readonly exit: () => void;
  readonly workspace: string;
}

export interface StartupGateProps {
  state: StartupGateState;
  width?: number;
}
