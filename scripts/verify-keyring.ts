// Canonical opt-in: COSMEW_VERIFY_KEYRING=1.
import {scriptEnvironment} from './environment';
import {SecureVault} from '@cosmew/security';

// Opt-in OS backend probe. Uses only a new Cosmew-owned entry and always deletes it.
if (scriptEnvironment('VERIFY_KEYRING') !== '1') {
  console.error('Set COSMEW_VERIFY_KEYRING=1 to create/read/delete one disposable Cosmew keyring entry.');
  process.exit(1);
}
const vault = new SecureVault();
const key = crypto.randomUUID();
const shortSecret = crypto.randomUUID();
const longOAuthSecret = JSON.stringify({
  v: 1,
  access: 'eyJhbGciOiJSUzI1NiJ9.' + 'a'.repeat(3200),
  refresh: 'rt_' + 'b'.repeat(320),
  expires: 1_900_000_000_000,
  clientID: 'smoke-client',
});
let created = false;
try {
  await vault.set(key, shortSecret);
  created = true;
  if ((await vault.get({kind: 'keyring', key})) !== shortSecret) throw new Error('Keyring short roundtrip failed');
  await vault.set(key, longOAuthSecret);
  if ((await vault.get({kind: 'keyring', key})) !== longOAuthSecret)
    throw new Error('Keyring multipart roundtrip failed');
  await vault.delete({kind: 'keyring', key});
  created = false;
  const removed = await vault.get({kind: 'keyring', key});
  console.log(
    JSON.stringify({
      platform: process.platform,
      backend: 'OS keyring',
      shortRoundtrip: true,
      multipartRoundtrip: true,
      deleted: removed === undefined,
    }),
  );
} finally {
  if (created) await vault.delete({kind: 'keyring', key});
}
