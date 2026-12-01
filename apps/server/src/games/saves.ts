import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

/** Internal save primitive. Authentication and payload replay validation precede player API use. */
export function saveGame(
  database: Database.Database,
  input: {
    userId: string;
    sessionId: string;
    baseVersion: number;
    payload: Record<string, unknown>;
  },
) {
  if (!Number.isSafeInteger(input.baseVersion) || input.baseVersion < 0)
    return { ok: false as const, code: "INVALID_VERSION" };
  const payloadJson = JSON.stringify(input.payload);
  return database.transaction(() => {
    const session = database
      .prepare("SELECT state FROM game_sessions WHERE id=? AND user_id=?")
      .get(input.sessionId, input.userId) as { state: string } | undefined;
    if (!session) return { ok: false as const, code: "SESSION_NOT_FOUND" };
    if (session.state !== "active")
      return { ok: false as const, code: "SESSION_CLOSED" };
    const current = database
      .prepare("SELECT version,payload_json FROM game_saves WHERE session_id=?")
      .get(input.sessionId) as
      | { version: number; payload_json: string }
      | undefined;
    const version = current?.version ?? 0;
    if (input.baseVersion !== version) {
      const id = randomUUID();
      database
        .prepare(
          "INSERT INTO game_save_conflicts(id,session_id,base_version,payload_json,created_at) VALUES (?,?,?,?,?)",
        )
        .run(id, input.sessionId, input.baseVersion, payloadJson, Date.now());
      return {
        ok: false as const,
        code: "SAVE_CONFLICT",
        currentVersion: version,
        conflictId: id,
      };
    }
    const nextVersion = version + 1;
    database
      .prepare(
        `INSERT INTO game_saves(session_id,version,payload_json,updated_at) VALUES (?,?,?,?)
      ON CONFLICT(session_id) DO UPDATE SET version=excluded.version,payload_json=excluded.payload_json,updated_at=excluded.updated_at`,
      )
      .run(input.sessionId, nextVersion, payloadJson, Date.now());
    return { ok: true as const, version: nextVersion };
  })();
}

export function getGameSave(
  database: Database.Database,
  userId: string,
  sessionId: string,
) {
  if (
    !database
      .prepare("SELECT 1 FROM game_sessions WHERE id=? AND user_id=?")
      .get(sessionId, userId)
  )
    return { ok: false as const, code: "SESSION_NOT_FOUND" };
  const current = database
    .prepare("SELECT version,payload_json FROM game_saves WHERE session_id=?")
    .get(sessionId) as { version: number; payload_json: string } | undefined;
  const conflicts = database
    .prepare(
      "SELECT id,base_version AS baseVersion,payload_json AS payloadJson,created_at AS createdAt FROM game_save_conflicts WHERE session_id=? ORDER BY created_at,id",
    )
    .all(sessionId) as {
    id: string;
    baseVersion: number;
    payloadJson: string;
    createdAt: number;
  }[];
  return {
    ok: true as const,
    version: current?.version ?? 0,
    payload: current ? (JSON.parse(current.payload_json) as unknown) : null,
    conflicts: conflicts.map((row) => ({
      id: row.id,
      baseVersion: row.baseVersion,
      payload: JSON.parse(row.payloadJson) as unknown,
      createdAt: row.createdAt,
    })),
  };
}
