const SENSITIVE_MEMORY_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bnpm_[A-Za-z0-9]{20,}\b/,
  /\bpypi-AgEI[A-Za-z0-9_-]{20,}\b/,
  /\bwhsec_[A-Za-z0-9_-]{16,}\b/,
  /\bSG\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\bAIza[0-9A-Za-z_-]{25,}\b/,
  /\bya29\.[0-9A-Za-z._-]{20,}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/i,
  /\bBasic\s+[A-Za-z0-9+/=]{16,}/,
  /\bAuthorization:\s*Basic\s+[A-Za-z0-9+/=]{12,}/i,
  /\b(?:postgres|postgresql|mysql|mongodb(?:\+srv)?|redis|rediss|amqp|amqps):\/\/[^/\s:@]+:[^/\s@]+@/i,
  /\b(?:Set-)?Cookie:\s*[^\r\n]*\b[A-Za-z0-9_.-]*(?:session|sess|token|auth|jwt|sid|csrf|xsrf|secret|key)[A-Za-z0-9_.-]*\s*=\s*[^\s;]{6,}/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\b(?:api[_-]?key|client[_-]?secret|access[_-]?token|refresh[_-]?token|private[_-]?key|password|passwd|db[_-]?pass)\s*[:=]\s*["']?[^\s"']{8,}/i,
];

export function containsSensitiveSecret(text: string): boolean {
  return SENSITIVE_MEMORY_PATTERNS.some(pattern => pattern.test(text));
}
