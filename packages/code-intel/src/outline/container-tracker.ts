import type {CStyleLineScan} from './c-style-scanner';
import type {StaticSymbol} from './types';

export interface PendingContainer {
  symbol: StaticSymbol;
  ownerDepth: number;
}

export function registerContainer(
  containers: {symbol: StaticSymbol; bodyDepth: number}[],
  sym: StaticSymbol,
  startDepth: number,
  scanned: CStyleLineScan,
): PendingContainer | null {
  if (scanned.braceDelta > 0) {
    containers.push({symbol: sym, bodyDepth: startDepth + 1});
    return null;
  }
  if (scanned.braceDelta === 0) {
    if (scanned.sawOpenBrace && /}\s*;?$/.test(scanned.code)) return null;
    if (/;\s*$/.test(scanned.code)) return null;
    return {symbol: sym, ownerDepth: startDepth};
  }
  return null;
}

const DECLARATION_START_RE =
  /^(?:(?:export|declare|public|private|fileprivate|protected|internal|open|sealed|abstract|final|case|data|pub|unsafe|async|static|override|virtual|inline|constexpr|suspend|implicit|lazy|given|readonly|extern)\s+)*(?:class|interface|struct|enum|record|protocol|trait|object|namespace|module|impl|type|function|func|fun|fn|def|const|let|var|val|mixin|extension|typedef|package|import|template)\b/;

export function advancePendingContainer(
  pending: PendingContainer | null,
  containers: {symbol: StaticSymbol; bodyDepth: number}[],
  startDepth: number,
  scanned: CStyleLineScan,
): {pending: PendingContainer | null; opened: boolean} {
  if (!pending) return {pending: null, opened: false};
  if (!scanned.code) return {pending, opened: false};
  if (startDepth < pending.ownerDepth) return {pending: null, opened: false};
  if (startDepth !== pending.ownerDepth) return {pending, opened: false};
  if (DECLARATION_START_RE.test(scanned.code)) return {pending: null, opened: false};
  if (scanned.braceDelta > 0) {
    containers.push({symbol: pending.symbol, bodyDepth: startDepth + 1});
    return {pending: null, opened: true};
  }
  if (scanned.braceDelta === 0 && scanned.sawOpenBrace && /}\s*;?$/.test(scanned.code)) {
    return {pending: null, opened: false};
  }
  if (/;\s*$/.test(scanned.code) && scanned.parenDelta <= 0) {
    return {pending: null, opened: false};
  }
  return {pending, opened: false};
}
