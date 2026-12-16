import {FutrynError, type Account, type NetworkPolicy, type Provider} from '@cosmew/contracts';
import type {SqliteSettings} from '@cosmew/persistence';

/** Mỗi transport sở hữu snapshot provider/tài khoản này trong suốt vòng đời của nó. */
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
      // Bao gồm thay đổi trên cùng kết nối và các commit từ tiến trình khác.
      // Ngay cả stream đang mở cũng phải ngừng chuyển tiếp chunk khi bị thu hồi quyền.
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
      // Provider sau khi phân tích không đổi. Trong các trường tài khoản còn lại
      // được policy đã cấu hình kiểm tra, chỉ có trường status có thể đã thay đổi.
      if (fresh.providerId !== account.providerId) throw new FutrynError('POLICY');
      if (status !== fresh.status) {
        policy.authorize(provider, fresh);
        status = fresh.status;
      }
      revision = current;
    },
  };
}
