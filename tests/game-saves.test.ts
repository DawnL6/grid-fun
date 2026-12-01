import { describe, expect, it } from "vitest";
import {
  openDatabase,
  seedDevelopmentSample,
} from "../apps/server/src/db/database";
import { getGameSave, saveGame } from "../apps/server/src/games/saves";

describe("versioned game saves", () => {
  it("keeps both server and stale device copies on conflict", () => {
    const { raw } = openDatabase(":memory:");
    try {
      seedDevelopmentSample(raw);
      raw
        .prepare(
          "INSERT INTO users(id,player_code,status,created_at) VALUES (?,?,?,?)",
        )
        .run("u1", "GF001", "active", Date.now());
      raw
        .prepare(
          "INSERT INTO game_sessions(id,user_id,level_id,mode,rule_version,state,started_at) VALUES (?,?,?,?,?,?,?)",
        )
        .run(
          "g1",
          "u1",
          "dev-tutorial-4x4",
          "classic",
          1,
          "active",
          Date.now(),
        );
      expect(
        saveGame(raw, {
          userId: "u1",
          sessionId: "g1",
          baseVersion: 0,
          payload: { board: "device-a" },
        }),
      ).toMatchObject({ ok: true, version: 1 });
      expect(
        saveGame(raw, {
          userId: "u1",
          sessionId: "g1",
          baseVersion: 0,
          payload: { board: "device-b" },
        }),
      ).toMatchObject({ ok: false, code: "SAVE_CONFLICT", currentVersion: 1 });
      expect(getGameSave(raw, "u1", "g1")).toMatchObject({
        ok: true,
        version: 1,
        payload: { board: "device-a" },
        conflicts: [{ payload: { board: "device-b" } }],
      });
      expect(getGameSave(raw, "other", "g1")).toMatchObject({
        ok: false,
        code: "SESSION_NOT_FOUND",
      });
      expect(
        saveGame(raw, {
          userId: "u1",
          sessionId: "g1",
          baseVersion: 1,
          payload: { board: "device-a-new" },
        }),
      ).toMatchObject({ ok: true, version: 2 });
      expect(
        (getGameSave(raw, "u1", "g1") as { conflicts: unknown[] }).conflicts,
      ).toHaveLength(1);
    } finally {
      raw.close();
    }
  });
});
