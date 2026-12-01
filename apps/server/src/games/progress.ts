import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { checkCompletionSubmission } from "./verify.js";
import type { Position } from "@grid-fun/core/rules";

/** Internal persistence only. Metrics must come from a trusted replay verifier before use. */
export function recordVerifiedCompletion(
  database: Database.Database,
  input: {
    userId: string;
    sessionId: string;
    positions: readonly Position[];
    stars: 1 | 2 | 3;
    durationSeconds: number;
    errorCount: number;
  },
) {
  if (
    !Number.isSafeInteger(input.durationSeconds) ||
    input.durationSeconds < 0 ||
    !Number.isSafeInteger(input.errorCount) ||
    input.errorCount < 0
  )
    return { ok: false as const, code: "INVALID_METRICS" };
  return database.transaction(() => {
    const prior = database
      .prepare(
        "SELECT id,stars FROM game_records WHERE session_id=? AND user_id=?",
      )
      .get(input.sessionId, input.userId) as
      | { id: string; stars: number }
      | undefined;
    if (prior)
      return {
        ok: true as const,
        applied: false,
        recordId: prior.id,
        stars: prior.stars,
      };
    const check = checkCompletionSubmission(database, input);
    if (!check.ok) return check;
    const recordId = randomUUID();
    database
      .prepare(
        "INSERT INTO game_records(id,session_id,user_id,stars,duration_seconds,error_count,completed_at) VALUES (?,?,?,?,?,?,?)",
      )
      .run(
        recordId,
        input.sessionId,
        input.userId,
        input.stars,
        input.durationSeconds,
        input.errorCount,
        Date.now(),
      );
    database
      .prepare(
        `INSERT INTO user_puzzle_progress(user_id,level_id,best_stars,best_duration_seconds)
      VALUES (?,?,?,?) ON CONFLICT(user_id,level_id) DO UPDATE SET
      best_stars=MAX(best_stars,excluded.best_stars),
      best_duration_seconds=MIN(COALESCE(best_duration_seconds,excluded.best_duration_seconds),excluded.best_duration_seconds)`,
      )
      .run(input.userId, check.levelId, input.stars, input.durationSeconds);
    database
      .prepare(
        "UPDATE game_sessions SET state='completed' WHERE id=? AND user_id=? AND state='active'",
      )
      .run(input.sessionId, input.userId);
    return { ok: true as const, applied: true, recordId, stars: input.stars };
  })();
}
