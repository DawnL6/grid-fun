import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { createBoard, type RegionMatrix } from "@grid-fun/core/board";
import { solve } from "@grid-fun/core/solver";
import { canonicalRegions } from "@grid-fun/core/canonical";
import { evaluateStars, type StarConfig } from "@grid-fun/core/evaluation";

export type DraftInput = { regions: RegionMatrix; starRules: StarConfig };
export type DraftResult =
  | { ok: true; id: string; size: number }
  | { ok: false; status: 409 | 422; code: string; message: string };
export type ValidatedDraft = {
  size: number;
  regions: RegionMatrix;
  solution: NonNullable<ReturnType<typeof solve>["first"]>;
  starRules: StarConfig;
  canonical: string;
};
export type ValidationResult =
  | { ok: true; draft: ValidatedDraft }
  | Extract<DraftResult, { ok: false }>;

export function validateLevelDraft(input: DraftInput): ValidationResult {
  let board;
  try {
    board = createBoard(input.regions);
    evaluateStars(input.starRules, {
      completed: false,
      durationSeconds: 0,
      errorCount: 0,
    });
  } catch {
    return {
      ok: false,
      status: 422,
      code: "INVALID_LEVEL",
      message: "Invalid board or star rules",
    };
  }
  const search = solve(board, {
    maxNodes: 100000,
    deadlineMs: Date.now() + 2000,
  });
  if (!search.exhaustive)
    return {
      ok: false,
      status: 422,
      code: "VALIDATION_INCOMPLETE",
      message: "Uniqueness could not be verified",
    };
  if (search.count !== 1 || !search.first)
    return {
      ok: false,
      status: 422,
      code: "NOT_UNIQUE",
      message: "Board must have exactly one solution",
    };

  return {
    ok: true,
    draft: {
      size: board.size,
      regions: board.regions,
      solution: search.first,
      starRules: input.starRules,
      canonical: canonicalRegions(board.regions),
    },
  };
}

export function persistValidatedDraft(
  database: Database.Database,
  draft: ValidatedDraft,
): DraftResult {
  return database.transaction((): DraftResult => {
    const existing = database
      .prepare("SELECT regions_json FROM levels")
      .all() as { regions_json: string }[];
    if (
      existing.some(
        (row) =>
          canonicalRegions(JSON.parse(row.regions_json)) === draft.canonical,
      )
    )
      return {
        ok: false,
        status: 409,
        code: "DUPLICATE_LEVEL",
        message: "Equivalent board already exists",
      };
    const id = randomUUID();
    database
      .prepare(
        `INSERT INTO levels
      (id,size,regions_json,solution_json,star_rules_json,rule_version,status,locked,created_at)
      VALUES (?,?,?,?,?,?,'draft',0,?)`,
      )
      .run(
        id,
        draft.size,
        JSON.stringify(draft.regions),
        JSON.stringify(draft.solution),
        JSON.stringify(draft.starRules),
        draft.starRules.ruleVersion,
        Date.now(),
      );
    return { ok: true, id, size: draft.size };
  })();
}

export function createLevelDraft(
  database: Database.Database,
  input: DraftInput,
): DraftResult {
  const result = validateLevelDraft(input);
  return result.ok ? persistValidatedDraft(database, result.draft) : result;
}
