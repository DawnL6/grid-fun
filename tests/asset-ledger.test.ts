import { describe, expect, it } from "vitest";
import { openDatabase } from "../apps/server/src/db/database";
import { applyAssetChange } from "../apps/server/src/assets/ledger";

describe("asset ledger", () => {
  it("applies one claim once and keeps balances and journal consistent", () => {
    const { raw } = openDatabase(":memory:");
    try {
      raw
        .prepare(
          "INSERT INTO users(id,player_code,status,created_at) VALUES (?,?,?,?)",
        )
        .run("u1", "GF001", "active", Date.now());
      const request = {
        userId: "u1",
        businessKey: "test:completion:1",
        snapshot: { version: 1 },
        delta: { coins: 20, energy: 5 },
      };
      const first = applyAssetChange(raw, request);
      expect(first).toMatchObject({
        ok: true,
        applied: true,
        balances: { coins: 20, energy: 5, hints: 0 },
      });
      const repeated = applyAssetChange(raw, request);
      expect(repeated).toMatchObject({
        ok: true,
        applied: false,
        claimId: first.ok ? first.claimId : "",
      });
      expect(
        applyAssetChange(raw, { ...request, delta: { coins: 30 } }),
      ).toMatchObject({ ok: false, code: "IDEMPOTENCY_CONFLICT" });
      expect(
        (
          raw.prepare("SELECT COUNT(*) AS n FROM reward_claims").get() as {
            n: number;
          }
        ).n,
      ).toBe(1);
      expect(
        (
          raw.prepare("SELECT COUNT(*) AS n FROM asset_transactions").get() as {
            n: number;
          }
        ).n,
      ).toBe(2);
      expect(
        raw
          .prepare(
            "SELECT coins,energy,hints FROM user_assets WHERE user_id='u1'",
          )
          .get(),
      ).toEqual({ coins: 20, energy: 5, hints: 0 });
    } finally {
      raw.close();
    }
  });

  it("rejects insufficient balance and rolls back the whole change", () => {
    const { raw } = openDatabase(":memory:");
    try {
      raw
        .prepare(
          "INSERT INTO users(id,player_code,status,created_at) VALUES (?,?,?,?)",
        )
        .run("u1", "GF001", "active", Date.now());
      expect(
        applyAssetChange(raw, {
          userId: "u1",
          businessKey: "test:bad",
          snapshot: {},
          delta: { coins: 5, energy: -1 },
        }),
      ).toMatchObject({ ok: false, code: "INSUFFICIENT_ASSETS" });
      expect(
        (
          raw.prepare("SELECT COUNT(*) AS n FROM reward_claims").get() as {
            n: number;
          }
        ).n,
      ).toBe(0);
      expect(
        (
          raw.prepare("SELECT COUNT(*) AS n FROM asset_transactions").get() as {
            n: number;
          }
        ).n,
      ).toBe(0);
      expect(
        raw.prepare("SELECT 1 FROM user_assets WHERE user_id='u1'").get(),
      ).toBeUndefined();
    } finally {
      raw.close();
    }
  });
});
