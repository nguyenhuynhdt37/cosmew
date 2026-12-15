import {FutrynError, type Account, type NetworkPolicy, type Provider} from '@cosmew/contracts';
import type {SqliteSettings} from '@cosmew/persistence';

/** One transport owns this provider/account snapshot for its lifetime. */
export function providerAccessPolicy(
  settings: Pick<SqliteSettings, 'cacheKey' | 'read'>,
  policy: NetworkPolicy,
  provider: Provider,
  account: Account,
): NetworkPolicy {
  let revision: string | undefined;
  let status: Account['status'] | undefined;
  return {
    authorize(candidate, owner) {
      if (candidate !== provider || owner !== account) throw new FutrynError('POLICY');
      const current = settings.cacheKey();
      if (current === revision) return;
      // Includes same-connection changes and commits from other processes.
      // Even an already-open stream must stop forwarding chunks on revocation.
      const snapshot = settings.read();
      const fresh = snapshot.accounts.find(entry => entry.id === account.id);
      const configured = snapshot.providers.find(entry => entry.id === provider.id);
      if (!fresh || !configured) throw new FutrynError('NOT_FOUND');
      if (
        (fresh.authGeneration ?? 1) !== (account.authGeneration ?? 1) ||
        !Bun.deepEquals(fresh.credential, account.credential) ||
        !Bun.deepEquals(configured, provider)
      )
        throw new FutrynError('POLICY');
      // The parsed provider is identical. Of the remaining account fields
      // examined by the configured policy, only status may have changed.
      if (fresh.providerId !== account.providerId) throw new FutrynError('POLICY');
      if (status !== fresh.status) {
        policy.authorize(provider, fresh);
        status = fresh.status;
      }
      revision = current;
    },
  };
}
