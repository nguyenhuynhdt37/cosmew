import type {Database} from 'bun:sqlite';
import type {AccountVerificationKey} from '@cosmew/contracts';

const verificationTtlMs = 24 * 60 * 60 * 1000;

export class SqliteAccountVerifications {
  constructor(private readonly db: Database) {}

  isFresh({accountId, authGeneration, providerId, modelId}: AccountVerificationKey, now = Date.now()): boolean {
    return !!this.db
      .query(
        `SELECT 1 FROM account_verifications
        WHERE account_id = ? AND auth_generation = ? AND provider_id = ? AND model_id = ?
          AND verified_at_ms > ? AND verified_at_ms <= ?`,
      )
      .get(accountId, authGeneration, providerId, modelId, now - verificationTtlMs, now);
  }

  record({accountId, authGeneration, providerId, modelId}: AccountVerificationKey, verifiedAtMs = Date.now()): void {
    // The generation must still be current when the probe finishes. The conditional write and the
    // settings triggers fence this even if another process logs out while a request is in flight.
    this.db
      .query(
        `INSERT INTO account_verifications
        (account_id, auth_generation, provider_id, model_id, verified_at_ms)
        SELECT ?1, ?2, ?3, ?4, ?5
        WHERE EXISTS (
          SELECT 1 FROM settings, json_each(settings.data, '$.accounts') account
          WHERE account.value ->> 'id' = ?1 AND account.value ->> 'providerId' = ?3
            AND coalesce(account.value ->> 'authGeneration', 1) = ?2
            AND account.value ->> 'status' <> 'logged-out'
        )
        ON CONFLICT(account_id, auth_generation, provider_id, model_id)
        DO UPDATE SET verified_at_ms = excluded.verified_at_ms`,
      )
      .run(accountId, authGeneration, providerId, modelId, verifiedAtMs);
  }

  invalidate(
    {accountId, authGeneration, providerId, modelId}: AccountVerificationKey,
    scope: 'account' | 'model',
  ): void {
    this.db
      .query(
        `DELETE FROM account_verifications
        WHERE account_id = ? AND auth_generation = ? AND provider_id = ?
          AND (? = 'account' OR model_id = ?)`,
      )
      .run(accountId, authGeneration, providerId, scope, modelId);
  }
}
