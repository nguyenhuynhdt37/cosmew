import {createMemo, createSignal} from 'solid-js';
import type {UpdateBannerState} from '../../features/composer/status/types';
import type {WelcomeUpdateHint} from '../../features/welcome/types';
import type {TuiUpdateCheck, TuiUpdateResult} from '../../types';
import type {UpdateBannerController} from '../types';

export interface UpdateBannerOptions {
  initialUpdateCheck?: TuiUpdateCheck | null;
}

export function useUpdateBanner(options: UpdateBannerOptions): UpdateBannerController {
  const [updateBanner, setUpdateBanner] = createSignal<UpdateBannerState | undefined>(
    options.initialUpdateCheck?.updateAvailable
      ? {
          kind: 'available',
          currentVersion: options.initialUpdateCheck.currentVersion,
          latestVersion: options.initialUpdateCheck.latestVersion,
        }
      : undefined,
  );
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = createSignal<string | undefined>(undefined);

  const visibleUpdateBanner = createMemo<UpdateBannerState | undefined>(() => {
    const current = updateBanner();
    if (!current) return undefined;
    if (current.kind === 'available' && dismissedUpdateVersion() === current.latestVersion) return undefined;
    return current;
  });

  const welcomeUpdateHint = createMemo<WelcomeUpdateHint | undefined>(() => {
    const current = visibleUpdateBanner();
    return current?.kind === 'available'
      ? {currentVersion: current.currentVersion, latestVersion: current.latestVersion}
      : undefined;
  });

  const applyUpdateCheckResult = (result: TuiUpdateCheck | null, explicit = false) => {
    if (!result) return;
    if (result.updateAvailable) {
      const current = updateBanner();
      if (!explicit && current?.kind === 'updated') return;
      if (explicit) setDismissedUpdateVersion(undefined);
      setUpdateBanner({
        kind: 'available',
        currentVersion: result.currentVersion,
        latestVersion: result.latestVersion,
      });
      return;
    }
    if (updateBanner()?.kind === 'available') {
      setUpdateBanner(undefined);
    }
  };

  const applyUpdateRunResult = (result: TuiUpdateResult) => {
    if (result.status === 'updated' && result.targetVersion) {
      setDismissedUpdateVersion(undefined);
      setUpdateBanner({kind: 'updated', version: result.targetVersion});
    } else if (result.status === 'scheduled') {
      setDismissedUpdateVersion(result.targetVersion);
      setUpdateBanner(undefined);
    } else if (result.status === 'up-to-date' && updateBanner()?.kind === 'available') {
      setUpdateBanner(undefined);
    }
  };

  const dismissUpdateBanner = () => {
    const current = updateBanner();
    if (!current) return;
    if (current.kind === 'available') setDismissedUpdateVersion(current.latestVersion);
    else setUpdateBanner(undefined);
  };

  return {
    visibleUpdateBanner,
    welcomeUpdateHint,
    applyUpdateCheckResult,
    applyUpdateRunResult,
    dismissUpdateBanner,
  };
}
