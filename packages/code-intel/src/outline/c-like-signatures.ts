import {CONTROL_KEYWORDS, isIdentChar} from './text-utils';
import type {StaticSymbol} from './types';

/** Skip a balanced `<...>` generic parameter list starting at `text[start] === '<'`. Returns index after `>`, or `-1`. */
export function skipBalancedAngles(text: string, start: number): number {
  if (text[start] !== '<') return -1;
  let angle = 1;
  let j = start + 1;
  while (j < text.length && angle > 0) {
    if (text[j] === '<') angle++;
    else if (text[j] === '>') angle--;
    j++;
  }
  return angle === 0 ? j : -1;
}

/** Linear-time parser for Kotlin `fun` and Swift `func`, supporting nested generics (`fun <T : Comparable<T>> foo()`). */
export function matchKotlinOrSwiftFunction(
  body: string,
  activeContainer: StaticSymbol | undefined,
): {name: string; kind: 'Function' | 'Method'; nameOffset: number} | null {
  const kwMatch = /^(?:fun|func)\s+/.exec(body);
  if (!kwMatch) return null;
  let i = kwMatch[0]!.length;
  const len = body.length;
  const skipWs = () => {
    while (i < len && (body[i] === ' ' || body[i] === '\t')) i++;
  };

  skipWs();
  if (body[i] === '<') {
    const after = skipBalancedAngles(body, i);
    if (after < 0) return null;
    i = after;
    skipWs();
  }

  // Handle optional Kotlin extension receiver (`List<T>.sumAll(` or `Foo.Bar.baz(`).
  let nameStart = i;
  let nameEnd = i;
  while (i < len) {
    const segStart = i;
    while (i < len && /[A-Za-z0-9_]/.test(body[i]!)) i++;
    if (i === segStart) return null;
    nameStart = segStart;
    nameEnd = i;
    if (body[i] === '<') {
      const after = skipBalancedAngles(body, i);
      if (after < 0) return null;
      i = after;
    }
    if (body[i] === '?') i++;
    if (body[i] === '.') {
      i++;
      continue;
    }
    break;
  }

  skipWs();
  if (body[i] !== '(') return null;
  const name = body.slice(nameStart, nameEnd);
  if (!name || CONTROL_KEYWORDS.has(name)) return null;
  return {
    name,
    kind: activeContainer && activeContainer.kind !== 'Namespace' ? 'Method' : 'Function',
    nameOffset: nameStart,
  };
}

/**
 * Linear-time C / C++ / Java / C# / Kotlin / Swift function & method matcher.
 * Handles C/C++ pointer-attached names (`int *foo()`), out-of-line C++ methods (`void A::foo()`),
 * C++ constructors/destructors, Kotlin generic `fun <T> foo()`, and Swift `init(...)`.
 */
export function matchCLikeFunction(
  body: string,
  activeContainer: StaticSymbol | undefined,
): {name: string; kind: 'Function' | 'Method'; nameOffset: number} | null {
  const inTypeContainer =
    activeContainer !== undefined && activeContainer.kind !== 'Namespace' && activeContainer.kind !== 'Module';

  // Swift initializers (`init(...)`, `init?(...)`, `init!(...)`)
  if (inTypeContainer || activeContainer?.name.startsWith('extension ')) {
    const initMatch = /^(?:(?:convenience|required|override|failable)\s+)*(init)[?!]?\s*(?:<[^>]{0,80}>)?\s*\(/d.exec(
      body,
    );
    if (initMatch) {
      return {name: 'init', kind: 'Method', nameOffset: initMatch.indices![1]![0]};
    }
  }

  // Kotlin `fun` / Swift `func` (including nested generic `fun <T : Comparable<T>> foo(...)` & extension receivers)
  const kSwift = matchKotlinOrSwiftFunction(body, activeContainer);
  if (kSwift) return kSwift;

  // Strip optional leading `template<...>` on single-line C++ template functions.
  let offset = 0;
  if (body.startsWith('template') && !isIdentChar(body[8])) {
    let j = 8;
    while (j < body.length && (body[j] === ' ' || body[j] === '\t')) j++;
    const after = skipBalancedAngles(body, j);
    if (after > 0) {
      j = after;
      while (j < body.length && (body[j] === ' ' || body[j] === '\t')) j++;
      offset = j;
    }
  }
  const rest = body.slice(offset);

  // Find the first `(` at angle-bracket depth 0 (skips `std::function<void(int)>`).
  let parenIdx = -1;
  let angle = 0;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i]!;
    if (ch === '<') angle++;
    else if (ch === '>' && angle > 0) angle--;
    else if (angle === 0) {
      if (ch === '(') {
        parenIdx = i;
        break;
      }
      if (ch === '=' || ch === ';' || ch === '{' || ch === '}' || ch === ',') return null;
    }
  }
  if (parenIdx <= 0 || angle !== 0) return null;

  let prefixEnd = parenIdx;
  while (prefixEnd > 0 && (rest[prefixEnd - 1] === ' ' || rest[prefixEnd - 1] === '\t')) prefixEnd--;

  // Optional method-level generic `<T>` immediately before `(` (Java/C#/C++).
  if (prefixEnd > 0 && rest[prefixEnd - 1] === '>') {
    let j = prefixEnd - 2;
    let a = 1;
    while (j >= 0 && a > 0) {
      if (rest[j] === '>') a++;
      else if (rest[j] === '<') a--;
      j--;
    }
    if (a === 0) {
      prefixEnd = j + 1;
      while (prefixEnd > 0 && (rest[prefixEnd - 1] === ' ' || rest[prefixEnd - 1] === '\t')) prefixEnd--;
    }
  }

  // Read function name (including optional `A::foo`, `Box<T>::push`, `~Foo`, `A::~A`) backwards from prefixEnd.
  let nameStart = prefixEnd;
  while (nameStart > 0 && /[A-Za-z0-9_~]/.test(rest[nameStart - 1]!)) nameStart--;
  if (nameStart === prefixEnd) return null;

  const baseName = rest.slice(nameStart, prefixEnd);
  const simpleBase = baseName.startsWith('~') ? baseName.slice(1) : baseName;
  if (!simpleBase || !/^[A-Za-z_]/.test(simpleBase) || CONTROL_KEYWORDS.has(simpleBase)) return null;

  // Walk backwards across C++ scope qualifiers `Class<T>::` / `ns::Class::`.
  let qualifiedStart = nameStart;
  while (qualifiedStart >= 2 && rest[qualifiedStart - 1] === ':' && rest[qualifiedStart - 2] === ':') {
    let q = qualifiedStart - 2;
    if (q > 0 && rest[q - 1] === '>') {
      let a = 1;
      q -= 2;
      while (q >= 0 && a > 0) {
        if (rest[q] === '>') a++;
        else if (rest[q] === '<') a--;
        q--;
      }
      if (a !== 0) break;
      q++;
    }
    const segEnd = q;
    while (q > 0 && /[A-Za-z0-9_]/.test(rest[q - 1]!)) q--;
    if (q === segEnd) break;
    qualifiedStart = q;
  }

  const fullName = rest.slice(qualifiedStart, prefixEnd);
  const retType = rest.slice(0, qualifiedStart).trim();

  if (!retType) {
    // Constructor or destructor inside a class/struct: `Foo(...)` / `~Foo(...)`.
    if (inTypeContainer && activeContainer && simpleBase === activeContainer.name) {
      return {name: fullName, kind: 'Method', nameOffset: offset + qualifiedStart};
    }
    // Out-of-line C++ constructor/destructor: `Foo::Foo(...)`, `ns::Foo::~Foo(...)`.
    if (fullName.includes('::')) {
      const segments = fullName.split('::');
      const ownerSeg = (segments[segments.length - 2] ?? '').replace(/<[^>]*>$/, '');
      if (ownerSeg && ownerSeg === simpleBase) {
        return {name: fullName, kind: 'Method', nameOffset: offset + qualifiedStart};
      }
    }
    return null;
  }

  // Validate return type: must start with identifier, contain only valid C-like type tokens,
  // have balanced `<>`, not start with a statement/control keyword (`void` IS a valid return type),
  // and separate from name by space or `*`/`&`/`>`.
  if (!/^[A-Za-z_][A-Za-z0-9_:<>,[\]*&.?~\s]*$/.test(retType)) return null;
  const firstWord = /^[A-Za-z_][A-Za-z0-9_]*/.exec(retType)?.[0] ?? '';
  if (firstWord !== 'void' && CONTROL_KEYWORDS.has(firstWord)) return null;

  let retAngle = 0;
  for (let i = 0; i < retType.length; i++) {
    if (retType[i] === '<') retAngle++;
    else if (retType[i] === '>') {
      retAngle--;
      if (retAngle < 0) return null;
    }
  }
  if (retAngle !== 0) return null;

  const charBeforeName = rest[qualifiedStart - 1];
  if (
    charBeforeName !== ' ' &&
    charBeforeName !== '\t' &&
    charBeforeName !== '*' &&
    charBeforeName !== '&' &&
    charBeforeName !== '>'
  ) {
    return null;
  }

  const isMethod = fullName.includes('::') || (activeContainer !== undefined && activeContainer.kind !== 'Namespace');
  return {
    name: fullName,
    kind: isMethod ? 'Method' : 'Function',
    nameOffset: offset + qualifiedStart,
  };
}
