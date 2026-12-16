import {CONTROL_KEYWORDS, isIdentChar} from './text-utils';
import type {StaticSymbol} from './types';

/** Bỏ qua danh sách tham số generic `<...>` cân bằng bắt đầu tại `text[start] === '<'`. Trả về chỉ số sau `>`, hoặc `-1`. */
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

/** Bộ phân tích thời gian tuyến tính cho `fun` của Kotlin và `func` của Swift, hỗ trợ generic lồng nhau (`fun <T : Comparable<T>> foo()`). */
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

  // Xử lý extension receiver tùy chọn của Kotlin (`List<T>.sumAll(` hoặc `Foo.Bar.baz(`).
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

const RETURN_TYPE_SEPARATORS = new Set([' ', '\t', '*', '&', '>']);

function skipBalancedAnglesBackward(text: string, endExclusive: number): number {
  if (endExclusive <= 0 || text[endExclusive - 1] !== '>') return -1;
  let angle = 1;
  let j = endExclusive - 2;
  while (j >= 0 && angle > 0) {
    if (text[j] === '>') angle++;
    else if (text[j] === '<') angle--;
    j--;
  }
  return angle === 0 ? j + 1 : -1;
}

function stripLeadingCppTemplate(body: string): number {
  if (!body.startsWith('template') || isIdentChar(body[8])) return 0;
  let j = 8;
  while (j < body.length && (body[j] === ' ' || body[j] === '\t')) j++;
  const after = skipBalancedAngles(body, j);
  if (after <= 0) return 0;
  j = after;
  while (j < body.length && (body[j] === ' ' || body[j] === '\t')) j++;
  return j;
}

function findTopLevelOpenParen(rest: string): number {
  let angle = 0;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i]!;
    if (ch === '<') angle++;
    else if (ch === '>' && angle > 0) angle--;
    else if (angle === 0) {
      if (ch === '(') return i > 0 ? i : -1;
      if (ch === '=' || ch === ';' || ch === '{' || ch === '}' || ch === ',') return -1;
    }
  }
  return -1;
}

function isValidCLikeReturnType(retType: string, charBeforeName: string | undefined): boolean {
  if (!/^[A-Za-z_][A-Za-z0-9_:<>,[\]*&.?~\s]*$/.test(retType)) return false;
  const firstWord = /^[A-Za-z_][A-Za-z0-9_]*/.exec(retType)?.[0] ?? '';
  if (firstWord !== 'void' && CONTROL_KEYWORDS.has(firstWord)) return false;

  let retAngle = 0;
  for (let i = 0; i < retType.length; i++) {
    if (retType[i] === '<') retAngle++;
    else if (retType[i] === '>') {
      retAngle--;
      if (retAngle < 0) return false;
    }
  }
  if (retAngle !== 0) return false;

  return charBeforeName !== undefined && RETURN_TYPE_SEPARATORS.has(charBeforeName);
}

/**
 * Bộ khớp hàm và phương thức thời gian tuyến tính cho C / C++ / Java / C# / Kotlin / Swift.
 * Hỗ trợ tên dính con trỏ C/C++ (`int *foo()`), phương thức C++ định nghĩa ngoài lớp (`void A::foo()`),
 * constructor/destructor C++, generic Kotlin `fun <T> foo()` và `init(...)` của Swift.
 */
export function matchCLikeFunction(
  body: string,
  activeContainer: StaticSymbol | undefined,
): {name: string; kind: 'Function' | 'Method'; nameOffset: number} | null {
  const inTypeContainer =
    activeContainer !== undefined && activeContainer.kind !== 'Namespace' && activeContainer.kind !== 'Module';

  // Hàm khởi tạo Swift (`init(...)`, `init?(...)`, `init!(...)`)
  if (inTypeContainer || activeContainer?.name.startsWith('extension ')) {
    const initMatch = /^(?:(?:convenience|required|override|failable)\s+)*(init)[?!]?\s*(?:<[^>]{0,80}>)?\s*\(/d.exec(
      body,
    );
    if (initMatch) {
      return {name: 'init', kind: 'Method', nameOffset: initMatch.indices![1]![0]};
    }
  }

  // `fun` của Kotlin / `func` của Swift (gồm generic lồng nhau `fun <T : Comparable<T>> foo(...)` và extension receiver)
  const kSwift = matchKotlinOrSwiftFunction(body, activeContainer);
  if (kSwift) return kSwift;

  // Lược bỏ tiền tố `template<...>` tùy chọn trên các hàm template C++ viết một dòng.
  const offset = stripLeadingCppTemplate(body);
  const rest = body.slice(offset);

  // Tìm dấu `(` đầu tiên ở độ sâu ngoặc nhọn 0 (bỏ qua `std::function<void(int)>`).
  const parenIdx = findTopLevelOpenParen(rest);
  if (parenIdx < 0) return null;

  let prefixEnd = parenIdx;
  while (prefixEnd > 0 && (rest[prefixEnd - 1] === ' ' || rest[prefixEnd - 1] === '\t')) prefixEnd--;

  // Tham số generic cấp phương thức `<T>` tùy chọn ngay trước `(` (Java/C#/C++).
  const openMethodAngles = skipBalancedAnglesBackward(rest, prefixEnd);
  if (openMethodAngles >= 0) {
    prefixEnd = openMethodAngles;
    while (prefixEnd > 0 && (rest[prefixEnd - 1] === ' ' || rest[prefixEnd - 1] === '\t')) prefixEnd--;
  }

  // Đọc ngược tên hàm từ prefixEnd (bao gồm các dạng `A::foo`, `Box<T>::push`, `~Foo`, `A::~A`).
  let nameStart = prefixEnd;
  while (nameStart > 0 && /[A-Za-z0-9_~]/.test(rest[nameStart - 1]!)) nameStart--;
  if (nameStart === prefixEnd) return null;

  const baseName = rest.slice(nameStart, prefixEnd);
  const simpleBase = baseName.startsWith('~') ? baseName.slice(1) : baseName;
  if (!simpleBase || !/^[A-Za-z_]/.test(simpleBase) || CONTROL_KEYWORDS.has(simpleBase)) return null;

  // Duyệt ngược qua các bộ định danh phạm vi C++ như `Class<T>::` / `ns::Class::`.
  let qualifiedStart = nameStart;
  while (qualifiedStart >= 2 && rest[qualifiedStart - 1] === ':' && rest[qualifiedStart - 2] === ':') {
    let q = qualifiedStart - 2;
    if (q > 0 && rest[q - 1] === '>') {
      const open = skipBalancedAnglesBackward(rest, q);
      if (open < 0) break;
      q = open;
    }
    const segEnd = q;
    while (q > 0 && /[A-Za-z0-9_]/.test(rest[q - 1]!)) q--;
    if (q === segEnd) break;
    qualifiedStart = q;
  }

  const fullName = rest.slice(qualifiedStart, prefixEnd);
  const retType = rest.slice(0, qualifiedStart).trim();

  if (!retType) {
    // Constructor hoặc destructor bên trong class/struct: `Foo(...)` / `~Foo(...)`.
    if (inTypeContainer && activeContainer && simpleBase === activeContainer.name) {
      return {name: fullName, kind: 'Method', nameOffset: offset + qualifiedStart};
    }
    // Constructor/destructor C++ định nghĩa ngoài lớp: `Foo::Foo(...)`, `ns::Foo::~Foo(...)`.
    if (fullName.includes('::')) {
      const segments = fullName.split('::');
      const ownerSeg = (segments[segments.length - 2] ?? '').replace(/<[^>]*>$/, '');
      if (ownerSeg && ownerSeg === simpleBase) {
        return {name: fullName, kind: 'Method', nameOffset: offset + qualifiedStart};
      }
    }
    return null;
  }

  if (!isValidCLikeReturnType(retType, rest[qualifiedStart - 1])) return null;

  const isMethod = fullName.includes('::') || (activeContainer !== undefined && activeContainer.kind !== 'Namespace');
  return {
    name: fullName,
    kind: isMethod ? 'Method' : 'Function',
    nameOffset: offset + qualifiedStart,
  };
}
