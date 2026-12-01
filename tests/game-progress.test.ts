import { describe, expect, it } from "vitest";
import {
  openDatabase,
  seedDevelopmentSample,
} from "../apps/server/src/db/database";
import { recordVerifiedCompletion } from "../apps/server/src/games/progress";

describe("internal game progress", () => {
  it("records once, upgrades stars across sessions, and keeps best time", () => {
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
          "UPDATE levels SET status='published',locked=1 WHERE id='dev-tutorial-4x4'",
        )
        .run();
      const solution = JSON.parse(
        (
          raw
            .prepare(
              "SELECT solution_json FROM levels WHERE id='dev-tutorial-4x4'",
            )
            .get() as { solution_json: string }
        ).solution_json,
      );
      const session = raw.prepare(
        "INSERT INTO game_sessions(id,user_id,level_id,mode,rule_version,state,started_at) VALUES (?,?,?,?,?,?,?)",
      );
      session.run(
        "g1",
        "u1",
        "dev-tutorial-4x4",
        "classic",
        1,
        "active",
        Date.now(),
      );
      const first = {
        userId: "u1",
        sessionId: "g1",
        positions: solution,
        stars: 2 as const,
        durationSeconds: 60,
        errorCount: 1,
      };
      expect(recordVerifiedCompletion(raw, first)).toMatchObject({
        ok: true,
        applied: true,
      });
      expect(recordVerifiedCompletion(raw, first)).toMatchObject({
        ok: true,
        applied: false,
      });
      expect(
        recordVerifiedCompletion(raw, { ...first, userId: "other" }),
      ).toMatchObject({ ok: false, code: "SESSION_NOT_FOUND" });
      session.run(
        "g2",
        "u1",
        "dev-tutorial-4x4",
        "classic",
        1,
        "active",
        Date.now(),
      );
      expect(
        recordVerifiedCompletion(raw, {
          ...first,
          sessionId: "g2",
          stars: 3,
          durationSeconds: 90,
        }),
      ).toMatchObject({ ok: true, applied: true });
      expect(
        raw
          .prepare(
            "SELECT best_stars,best_duration_seconds FROM user_puzzle_progress WHERE user_id='u1'",
          )
          .get(),
      ).toEqual({ best_stars: 3, best_duration_seconds: 60 });
      expect(
        (
          raw.prepare("SELECT COUNT(*) AS n FROM game_records").get() as {
            n: number;
          }
        ).n,
      ).toBe(2);
    } finally {
      raw.close();
    }
  });
});
