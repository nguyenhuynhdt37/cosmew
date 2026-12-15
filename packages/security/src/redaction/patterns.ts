export interface RedactionStage {
  push(chunk: string): string;
  finish(): string;
}

export const REDACTED = '[REDACTED]';
export const KEY_PREFIX = 'sk-';
export const WHITESPACE_RE = /\s/;
export const WORD_CHAR_RE = /\w/;
export const MAX_PEM_HEADER_LABEL_CHARS = 64;
export const MAX_PEM_HEADER_CHARS = '-----BEGIN '.length + MAX_PEM_HEADER_LABEL_CHARS + 'PRIVATE KEY-----'.length;
export const MAX_PEM_BODY_CHARS = 16 * 1024;
export const PRIVATE_KEY_HEADER_RE = /-----BEGIN [A-Z0-9 ]{0,64}PRIVATE KEY-----/g;
export const PRIVATE_KEY_END_RE = /-----END [A-Z0-9 ]{0,64}PRIVATE KEY-----/;
export const PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN [A-Z0-9 ]{0,64}PRIVATE KEY-----(?:[\s\S]{0,16384}?-----END [A-Z0-9 ]{0,64}PRIVATE KEY-----)?/g;
export const PEM_HEADER_PARTIAL_RE =
  /(?:-----BEGIN [A-Z0-9 ]{0,64}(?:P(?:R(?:I(?:V(?:A(?:T(?:E(?: (?:K(?:E(?:Y(?:-{1,4})?)?)?)?)?)?)?)?)?)?)?)?|-----B(?:E(?:G(?:I(?:N)?)?)?)?|-{1,5})$/;

export const STRUCTURED_SECRET_RE = new RegExp(
  [
    '\\bghp_[A-Za-z0-9]{36,}',
    '\\bgithub_pat_[A-Za-z0-9_]{22,}',
    '\\bglpat-[A-Za-z0-9_-]{20,}',
    '\\bxox[abprs]-[A-Za-z0-9-]{10,}',
    '\\bnpm_[A-Za-z0-9]{30,}',
    '\\bpypi-AgEI[A-Za-z0-9_-]{20,}',
    '\\bAIza[0-9A-Za-z_-]{35,}',
    '\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b',
    '\\beyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\b',
  ].join('|'),
  'g',
);

export const STRUCTURED_PREFIX_LITERALS = [
  'ghp_',
  'github_pat_',
  'glpat-',
  'npm_',
  'pypi-AgEI',
  'AIza',
  'AKIA',
  'ASIA',
  'eyJ',
] as const;

export const GREEDY_STRUCTURED_SWALLOWERS: readonly {match: RegExp; cont: RegExp}[] = [
  {match: /^ghp_[A-Za-z0-9]{36,}$/, cont: /[A-Za-z0-9]/},
  {match: /^github_pat_[A-Za-z0-9_]{22,}$/, cont: /[A-Za-z0-9_]/},
  {match: /^glpat-[A-Za-z0-9_-]{20,}$/, cont: /[A-Za-z0-9_-]/},
  {match: /^xox[abprs]-[A-Za-z0-9-]{10,}$/, cont: /[A-Za-z0-9-]/},
  {match: /^npm_[A-Za-z0-9]{30,}$/, cont: /[A-Za-z0-9]/},
  {match: /^pypi-AgEI[A-Za-z0-9_-]{20,}$/, cont: /[A-Za-z0-9_-]/},
  {match: /^AIza[0-9A-Za-z_-]{35,}$/, cont: /[0-9A-Za-z_-]/},
];

export const JWT_VIABLE_TAIL_RE =
  /^eyJ(?:[A-Za-z0-9_-]*|[A-Za-z0-9_-]{10,}\.(?:e(?:y(?:J(?:[A-Za-z0-9_-]*|[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*))?)?)?)$/;
export const TOKEN_CHAR_RE = /[A-Za-z0-9_.-]/;
export const MAX_JWT_HOLD_CHARS = 16 * 1024;
export const BEARER_STOPWORD_MAX_LEN = 6;

const BEARER_ENGLISH_STOPWORDS = new Set([
  'about',
  'and',
  'any',
  'are',
  'around',
  'but',
  'can',
  'could',
  'for',
  'from',
  'had',
  'has',
  'have',
  'her',
  'his',
  'into',
  'its',
  'may',
  'might',
  'must',
  'not',
  'off',
  'onto',
  'our',
  'out',
  'over',
  'per',
  'shall',
  'should',
  'than',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'too',
  'under',
  'upon',
  'was',
  'were',
  'what',
  'when',
  'where',
  'which',
  'who',
  'whom',
  'whose',
  'will',
  'with',
  'would',
  'your',
]);

/** True when a token after `Bearer ` looks like a credential rather than ordinary English prose. */
export function isBearerSecretToken(token: string): boolean {
  if (!token) return false;
  if (token.length < 3 && /^[a-z]+$/i.test(token)) return false;
  return !BEARER_ENGLISH_STOPWORDS.has(token.toLowerCase());
}

/** Applies all built-in dynamic secret redaction rules in the exact same order as `streamRedaction()`. */
export function redactDynamicSecrets(value: string): string {
  return value
    .replace(/\b(Bearer\s+)([^\s"']+)/gi, (match, prefix: string, token: string) =>
      isBearerSecretToken(token) ? `${prefix}${REDACTED}` : match,
    )
    .replace(PRIVATE_KEY_BLOCK_RE, REDACTED)
    .replace(STRUCTURED_SECRET_RE, REDACTED)
    .replace(/\bsk-[\w-]+/g, REDACTED);
}
