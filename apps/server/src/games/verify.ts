import type Database from "better-sqlite3";
import { createBoard, type RegionMatrix } from "@grid-fun/core/board";
import { isComplete, type Position } from "@grid-fun/core/rules";

export type CompletionCheck =
  | { ok: true; levelId: string; ruleVersion: number }
  | {
      ok: false;
      code:
        | "SESSION_NOT_FOUND"
        | "SESSION_CLOSED"
        | "LEVEL_UNAVAILABLE"
        | "RULE_VERSION_MISMATCH"
        | "INVALID_BOARD";
    };

/** Checks the submitted board against the server-owned session and locked puzzle. */
export function checkCompletionSubmission(
  database: Database.Database,
  input: { userId: string; sessionId: string; positions: readonly Position[] },
): CompletionCheck {
  const row = database
    .prepare(
      `SELECT g.state,g.level_id AS levelId,g.rule_version AS sessionRuleVersion,
    l.status AS levelStatus,l.locked,l.regions_json AS regionsJson,
    l.solution_json AS solutionJson,l.rule_version AS levelRuleVersion
    FROM game_sessions g JOIN levels l ON l.id=g.level_id WHERE g.id=? AND g.user_id=?`,
    )
    .get(input.sessionId, input.userId) as
    | {
        state: string;
        levelId: string;
        sessionRuleVersion: number;
        levelStatus: string;
        locked: number;
        regionsJson: string;
        solutionJson: string;
        levelRuleVersion: number;
      }
    | undefined;
  if (!row) return { ok: false, code: "SESSION_NOT_FOUND" };
  if (row.state !== "active") return { ok: false, code: "SESSION_CLOSED" };
  if (row.levelStatus !== "published" || row.locked !== 1)
    return { ok: false, code: "LEVEL_UNAVAILABLE" };
  if (row.sessionRuleVersion !== row.levelRuleVersion)
    return { ok: false, code: "RULE_VERSION_MISMATCH" };
  try {
    const board = createBoard(JSON.parse(row.regionsJson) as RegionMatrix);
    const solution = JSON.parse(row.solutionJson) as Position[];
    const key = (positions: readonly Position[]) =>
      positions
        .map((p) => `${p.row},${p.column}`)
        .sort()
        .join("|");
    if (
      !isComplete(board, input.positions) ||
      key(input.positions) !== key(solution)
    )
      return { ok: false, code: "INVALID_BOARD" };
  } catch {
    return { ok: false, code: "INVALID_BOARD" };
  }
  return { ok: true, levelId: row.levelId, ruleVersion: row.levelRuleVersion };
}
