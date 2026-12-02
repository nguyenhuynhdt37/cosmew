import {projectVerificationCheckStatus, type VerificationSnapshot} from '@cosmew/contracts';

/**
 * Footer chip for the session's verification state. Hidden when verification is off unless the
 * session resumed from an active verification mode so mode drift remains visible.
 * A live QA run reads `verify: adaptive … QA 2/6 browser_click`; the contract already drops tool
 * names too long for the footer, and control characters from tool names never reach the chip.
 */
export function verificationChipLabel(snapshot: VerificationSnapshot): string | undefined {
  if (snapshot.mode === 'off' && !snapshot.resumedFromMode) return undefined;
  const status = projectVerificationCheckStatus(snapshot);
  if (status.state === 'unchecked') return `verify: ${snapshot.mode}`;
  // `\s` also covers the Unicode line and paragraph separators.
  const label = status.shortLabel.replace(/[\s\u0000-\u001f\u007f-\u009f]+/g, ' ').trim();
  return `verify: ${snapshot.mode} ${label}`;
}
