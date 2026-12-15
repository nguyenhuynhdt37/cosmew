/**
 * Built-in read policy for TOOLS1 (ADR 0017). Evaluation order is deny → ask → allow: the first
 * category with a match decides, so no allow can override a deny. There are no user-editable
 * rules in this slice; outside-workspace paths never reach here (the workspace layer denies them).
 */

/**
 * File names whose contents are usually secrets. One table feeds both the read tool (ask) and the
 * command sandbox (always masked, ADR 0022), so the two cannot drift apart. Matching ignores case.
 */
export const SECRET_FILE_RULES: readonly {match: 'exact' | 'prefix' | 'suffix'; value: string}[] = [
  {match: 'exact', value: '.env'},
  {match: 'prefix', value: '.env.'},
  {match: 'suffix', value: '.pem'},
  {match: 'suffix', value: '.key'},
  {match: 'suffix', value: '.p12'},
  {match: 'suffix', value: '.pfx'},
  {match: 'prefix', value: 'id_rsa'},
  {match: 'prefix', value: 'id_ed25519'},
  {match: 'prefix', value: 'id_ecdsa'},
  {match: 'exact', value: '.npmrc'},
  {match: 'exact', value: '.netrc'},
  {match: 'exact', value: '.pgpass'},
];

/** Templates that are meant to be shared. */
export const SECRET_FILE_EXCEPTIONS: readonly string[] = ['.env.example', '.env.sample', '.env.template'];

/**
 * Directories under the user's home that commands can never read or write (ADR 0061): credentials,
 * key material, keychains, browser profiles and the state of other agents. Reads everywhere else
 * are allowed; this is the default sensitive list, `Read(...)` deny rules add to it.
 */
export const SENSITIVE_HOME_PATHS: readonly string[] = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.azure',
  '.kube',
  '.config/gcloud',
  '.config/gh',
  '.config/op',
  '.docker/config.json',
  '.git-credentials',
  '.codex',
  '.claude',
  '.cosmew',
  '.futryn',
  '.hannes',
  'Library/Keychains',
  'Library/Cookies',
  'Library/Safari',
  'Library/Mail',
  'Library/Messages',
  'Library/Application Support/Google/Chrome',
  'Library/Application Support/Chromium',
  'Library/Application Support/Microsoft Edge',
  'Library/Application Support/BraveSoftware',
  'Library/Application Support/Arc',
  'Library/Application Support/Vivaldi',
  'Library/Application Support/Firefox',
  'Library/Application Support/com.apple.sharedfilelist',
  '.mozilla',
  '.config/google-chrome',
  '.config/chromium',
  '.config/BraveSoftware',
  '.local/share/keyrings',
];

export const PROTECTED_STATE_READ_REASON = 'hannes-state';

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const SECRET_NAMES = SECRET_FILE_RULES.map(
  rule =>
    new RegExp(
      rule.match === 'exact'
        ? `^${escape(rule.value)}$`
        : rule.match === 'prefix'
          ? `^${escape(rule.value)}${rule.value.endsWith('.') ? '.+' : ''}`
          : `${escape(rule.value)}$`,
      'i',
    ),
);
const SECRET_EXCEPTIONS = SECRET_FILE_EXCEPTIONS.map(name => new RegExp(`^${escape(name)}$`, 'i'));

/** Match secret-file policy against a normalized or native path. */
export function isSecretFile(path: string): boolean {
  const name = path.split(/[\\/]/).at(-1) ?? '';
  return SECRET_NAMES.some(pattern => pattern.test(name)) && !SECRET_EXCEPTIONS.some(pattern => pattern.test(name));
}
