import { describe, expect, it } from "vitest";
import {
  openDatabase,
  seedDevelopmentSample,
} from "../apps/server/src/db/database";
import { checkCompletionSubmission } from "../apps/server/src/games/verify";

describe("server completion check", () => {
  it("requires the session owner, active session, published level and exact solved board", () => {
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
      const solution = JSON.parse(
        (
          raw
            .prepare(
              "SELECT solution_json FROM levels WHERE id='dev-tutorial-4x4'",
            )
            .get() as { solution_json: string }
        ).solution_json,
      );
      expect(
        checkCompletionSubmission(raw, {
          userId: "u2",
          sessionId: "g1",
          positions: solution,
        }),
      ).toMatchObject({ ok: false, code: "SESSION_NOT_FOUND" });
      expect(
        checkCompletionSubmission(raw, {
          userId: "u1",
          sessionId: "g1",
          positions: [],
        }),
      ).toMatchObject({ ok: false, code: "INVALID_BOARD" });
      expect(
        checkCompletionSubmission(raw, {
          userId: "u1",
          sessionId: "g1",
          positions: solution,
        }),
      ).toMatchObject({ ok: true, levelId: "dev-tutorial-4x4" });
      raw
        .prepare("UPDATE game_sessions SET state='completed' WHERE id='g1'")
        .run();
      expect(
        checkCompletionSubmission(raw, {
          userId: "u1",
          sessionId: "g1",
          positions: solution,
        }),
      ).toMatchObject({ ok: false, code: "SESSION_CLOSED" });
    } finally {
      raw.close();
    }
  });
});
