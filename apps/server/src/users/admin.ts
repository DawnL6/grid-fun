import type Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { requireAdmin } from "../auth/routes.js";

type UserRow = {
  id: string;
  player_code: string;
  status: "active" | "disabled";
  created_at: number;
  has_wechat: number;
  completed_levels: number;
  record_count: number;
};

function userView(row: UserRow) {
  return {
    id: row.id,
    playerCode: row.player_code,
    status: row.status,
    createdAt: row.created_at,
    hasWechat: Boolean(row.has_wechat),
    completedLevels: row.completed_levels,
    recordCount: row.record_count,
  };
}

export function registerAdminUserRoutes(
  app: FastifyInstance,
  database: Database.Database,
) {
  app.get<{
    Querystring: {
      keyword?: string;
      status?: "active" | "disabled";
      page?: number;
      pageSize?: number;
    };
  }>(
    "/api/v1/admin/users",
    {
      schema: {
        tags: ["admin-users"],
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            keyword: { type: "string", maxLength: 64 },
            status: { type: "string", enum: ["active", "disabled"] },
            page: { type: "integer", minimum: 1, maximum: 100000 },
            pageSize: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
      },
    },
    async (request, reply) => {
      if (!requireAdmin(request, reply, database)) return reply;
      const page = request.query.page ?? 1;
      const pageSize = request.query.pageSize ?? 20;
      const filters: string[] = [];
      const values: string[] = [];
      if (request.query.keyword) {
        filters.push("(instr(u.id, ?) > 0 OR instr(u.player_code, ?) > 0)");
        values.push(request.query.keyword, request.query.keyword);
      }
      if (request.query.status) {
        filters.push("u.status = ?");
        values.push(request.query.status);
      }
      const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
      const total = (
        database
          .prepare(`SELECT COUNT(*) AS n FROM users u ${where}`)
          .get(...values) as { n: number }
      ).n;
      const rows = database
        .prepare(
          `SELECT u.id,u.player_code,u.status,u.created_at,
        (u.wechat_openid IS NOT NULL) AS has_wechat,
        (SELECT COUNT(*) FROM user_puzzle_progress p WHERE p.user_id=u.id AND p.best_stars>0) AS completed_levels,
        (SELECT COUNT(*) FROM game_records r WHERE r.user_id=u.id) AS record_count
        FROM users u ${where} ORDER BY u.created_at DESC,u.id DESC LIMIT ? OFFSET ?`,
        )
        .all(...values, pageSize, (page - 1) * pageSize) as UserRow[];
      return { items: rows.map(userView), total, page, pageSize };
    },
  );

  app.get<{
    Params: { id: string };
    Querystring: { page?: number; pageSize?: number };
  }>(
    "/api/v1/admin/users/:id",
    {
      schema: {
        tags: ["admin-users"],
        params: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", minLength: 1, maxLength: 128 } },
        },
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            page: { type: "integer", minimum: 1, maximum: 100000 },
            pageSize: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
      },
    },
    async (request, reply) => {
      if (!requireAdmin(request, reply, database)) return reply;
      const user = database
        .prepare(
          `SELECT u.id,u.player_code,u.status,u.created_at,
        (u.wechat_openid IS NOT NULL) AS has_wechat,
        (SELECT COUNT(*) FROM user_puzzle_progress p WHERE p.user_id=u.id AND p.best_stars>0) AS completed_levels,
        (SELECT COUNT(*) FROM game_records r WHERE r.user_id=u.id) AS record_count
        FROM users u WHERE u.id=?`,
        )
        .get(request.params.id) as UserRow | undefined;
      if (!user)
        return reply.code(404).send({
          code: "NOT_FOUND",
          message: "User not found",
          requestId: request.id,
        });
      const page = request.query.page ?? 1;
      const pageSize = request.query.pageSize ?? 20;
      const assets = database
        .prepare("SELECT coins,energy,hints FROM user_assets WHERE user_id=?")
        .get(user.id) as
        | { coins: number; energy: number; hints: number }
        | undefined;
      const activeSaves = (
        database
          .prepare(
            "SELECT COUNT(*) AS n FROM game_saves s JOIN game_sessions g ON g.id=s.session_id WHERE g.user_id=? AND g.state='active'",
          )
          .get(user.id) as { n: number }
      ).n;
      const records = database
        .prepare(
          `SELECT r.id,g.mode,g.level_id AS levelId,r.stars,
        r.duration_seconds AS durationSeconds,r.error_count AS errorCount,r.completed_at AS completedAt
        FROM game_records r JOIN game_sessions g ON g.id=r.session_id
        WHERE r.user_id=? ORDER BY r.completed_at DESC,r.id DESC LIMIT ? OFFSET ?`,
        )
        .all(user.id, pageSize, (page - 1) * pageSize);
      return {
        ...userView(user),
        assets: assets ?? null,
        activeSaves,
        records: { items: records, total: user.record_count, page, pageSize },
      };
    },
  );
}
