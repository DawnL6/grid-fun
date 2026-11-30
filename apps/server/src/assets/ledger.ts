import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

export type AssetBalances = { coins: number; energy: number; hints: number };
export type AssetDelta = Partial<AssetBalances>;
export type GrantResult =
  | { ok: true; applied: boolean; claimId: string; balances: AssetBalances }
  | {
      ok: false;
      code:
        | "USER_NOT_FOUND"
        | "INVALID_DELTA"
        | "INSUFFICIENT_ASSETS"
        | "IDEMPOTENCY_CONFLICT";
    };

const assetTypes = ["coins", "energy", "hints"] as const;

/** Internal ledger primitive. Business policy and caller authorization are separate gates. */
export function applyAssetChange(
  database: Database.Database,
  input: {
    userId: string;
    businessKey: string;
    snapshot: Record<string, unknown>;
    delta: AssetDelta;
  },
): GrantResult {
  const entries = assetTypes.filter((type) => input.delta[type] !== undefined);
  if (
    !input.businessKey ||
    entries.length === 0 ||
    entries.some((type) => !Number.isSafeInteger(input.delta[type]))
  )
    return { ok: false, code: "INVALID_DELTA" };
  const snapshotJson = JSON.stringify({
    snapshot: input.snapshot,
    delta: input.delta,
  });
  return database.transaction((): GrantResult => {
    if (!database.prepare("SELECT 1 FROM users WHERE id=?").get(input.userId))
      return { ok: false, code: "USER_NOT_FOUND" };
    const existing = database
      .prepare(
        "SELECT id,snapshot_json FROM reward_claims WHERE user_id=? AND business_key=?",
      )
      .get(input.userId, input.businessKey) as
      | { id: string; snapshot_json: string }
      | undefined;
    if (existing && existing.snapshot_json !== snapshotJson)
      return { ok: false, code: "IDEMPOTENCY_CONFLICT" };
    const balances = (database
      .prepare("SELECT coins,energy,hints FROM user_assets WHERE user_id=?")
      .get(input.userId) as AssetBalances | undefined) ?? {
      coins: 0,
      energy: 0,
      hints: 0,
    };
    if (existing)
      return { ok: true, applied: false, claimId: existing.id, balances };
    const next = { ...balances };
    for (const type of entries) {
      const value = next[type] + (input.delta[type] ?? 0);
      if (!Number.isSafeInteger(value) || value < 0)
        return { ok: false, code: "INSUFFICIENT_ASSETS" };
      next[type] = value;
    }
    const claimId = randomUUID();
    const now = Date.now();
    database
      .prepare(
        "INSERT INTO reward_claims(id,user_id,business_key,snapshot_json,created_at) VALUES (?,?,?,?,?)",
      )
      .run(claimId, input.userId, input.businessKey, snapshotJson, now);
    database
      .prepare(
        `INSERT INTO user_assets(user_id,coins,energy,hints) VALUES (?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET coins=excluded.coins,energy=excluded.energy,hints=excluded.hints`,
      )
      .run(input.userId, next.coins, next.energy, next.hints);
    const insert = database.prepare(`INSERT INTO asset_transactions
      (id,claim_id,user_id,asset_type,delta,before_value,after_value,created_at)
      VALUES (?,?,?,?,?,?,?,?)`);
    for (const type of entries) {
      const delta = input.delta[type] ?? 0;
      insert.run(
        randomUUID(),
        claimId,
        input.userId,
        type,
        delta,
        balances[type],
        next[type],
        now,
      );
    }
    return { ok: true, applied: true, claimId, balances: next };
  })();
}
