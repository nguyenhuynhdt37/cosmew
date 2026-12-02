import {projectVerificationCheckStatus, type VerificationSnapshot} from '@cosmew/contracts';

/**
 * Footer chip for the session's verification state. Hidden when verification is off unless the
 * session resumed from an active verification mode so mode drift remains visible.
 */
export function verificationChipLabel(snapshot: VerificationSnapshot): string | undefined {
  if (snapshot.mode === 'off' && !snapshot.resumedFromMode) return undefined;
  const status = projectVerificationCheckStatus(snapshot);
  return status.state === 'unchecked' ? `verify: ${snapshot.mode}` : `verify: ${snapshot.mode} ${status.shortLabel}`;
}
