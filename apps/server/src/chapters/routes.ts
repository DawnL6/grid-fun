import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { requireAdmin } from "../auth/routes.js";

type ChapterRow = {
  id: string;
  name: string;
  cover_url: string | null;
  recommended_theme_id: string | null;
  sort_order: number;
  status: string;
  created_at: number;
};
const paramsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 128 } },
} as const;
const chapterBodySchema = {
  type: "object",
  additionalProperties: false,
  required: ["name"],
  properties: {
    name: { type: "string", minLength: 1, maxLength: 80, pattern: "\\S" },
    coverUrl: { type: "string", maxLength: 500 },
    recommendedThemeId: { type: "string", maxLength: 128 },
  },
} as const;

function view(row: ChapterRow) {
  return {
    id: row.id,
    name: row.name,
    coverUrl: row.cover_url,
    recommendedThemeId: row.recommended_theme_id,
    sortOrder: row.sort_order,
    status: row.status,
    createdAt: row.created_at,
  };
}

export function registerChapterRoutes(
  app: FastifyInstance,
  database: Database.Database,
) {
  app.get("/api/v1/chapters", { schema: { tags: ["chapters"] } }, async () => {
    const rows = database
      .prepare(
        `SELECT c.*,COUNT(cl.id) AS level_count FROM chapters c
      JOIN chapter_levels cl ON cl.chapter_id=c.id AND cl.status='published'
      JOIN levels l ON l.id=cl.level_id AND l.status='published'
      WHERE c.status='published' GROUP BY c.id ORDER BY c.sort_order,c.id`,
      )
      .all() as (ChapterRow & { level_count: number })[];
    return {
      items: rows.map((row) => ({ ...view(row), levelCount: row.level_count })),
    };
  });

  app.get<{
    Querystring: { chapterId: string; page?: number; pageSize?: number };
  }>(
    "/api/v1/classic/levels",
    {
      schema: {
        tags: ["chapters"],
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["chapterId"],
          properties: {
            chapterId: { type: "string", minLength: 1 },
            page: { type: "integer", minimum: 1 },
            pageSize: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
      },
    },
    async (request) => {
      const { chapterId } = request.query;
      const page = request.query.page ?? 1;
      const pageSize = request.query.pageSize ?? 20;
      const from = `FROM chapter_levels cl JOIN chapters c ON c.id=cl.chapter_id
        JOIN levels l ON l.id=cl.level_id WHERE c.id=? AND c.status='published'
        AND cl.status='published' AND l.status='published'`;
      const total = (
        database.prepare(`SELECT COUNT(*) AS n ${from}`).get(chapterId) as {
          n: number;
        }
      ).n;
      const rows = database
        .prepare(
          `SELECT cl.level_id AS id,cl.classic_sequence AS sequence,l.size,l.regions_json AS regionsJson,l.star_rules_json AS starRulesJson,l.rule_version AS ruleVersion ${from} ORDER BY cl.classic_sequence LIMIT ? OFFSET ?`,
        )
        .all(chapterId, pageSize, (page - 1) * pageSize) as {
        id: string;
        sequence: number;
        size: number;
        regionsJson: string;
        starRulesJson: string;
        ruleVersion: number;
      }[];
      return {
        items: rows.map((row) => ({
          id: row.id,
          sequence: row.sequence,
          size: row.size,
          regions: JSON.parse(row.regionsJson) as unknown,
          starRules: JSON.parse(row.starRulesJson) as unknown,
          ruleVersion: row.ruleVersion,
        })),
        total,
        page,
        pageSize,
      };
    },
  );

  app.post<{
    Body: { name: string; coverUrl?: string; recommendedThemeId?: string };
  }>(
    "/api/v1/admin/chapters",
    { schema: { tags: ["admin-chapters"], body: chapterBodySchema } },
    async (request, reply) => {
      if (!requireAdmin(request, reply, database)) return reply;
      const id = randomUUID();
      try {
        database.transaction(() => {
          const order = (
            database
              .prepare(
                "SELECT COALESCE(MAX(sort_order),0)+1 AS n FROM chapters",
              )
              .get() as { n: number }
          ).n;
          database
            .prepare(
              "INSERT INTO chapters(id,name,cover_url,recommended_theme_id,sort_order,status,created_at) VALUES (?,?,?,?,?,'draft',?)",
            )
            .run(
              id,
              request.body.name.trim(),
              request.body.coverUrl || null,
              request.body.recommendedThemeId || null,
              order,
              Date.now(),
            );
        })();
      } catch (error) {
        if (error instanceof Error && error.message.includes("UNIQUE"))
          return reply.code(409).send({
            code: "DUPLICATE_CHAPTER",
            message: "Chapter name already exists",
            requestId: request.id,
          });
        throw error;
      }
      return reply.code(201).send({ id, status: "draft" });
    },
  );

  app.get(
    "/api/v1/admin/chapters",
    { schema: { tags: ["admin-chapters"] } },
    async (request, reply) => {
      if (!requireAdmin(request, reply, database)) return reply;
      const rows = database
        .prepare("SELECT * FROM chapters ORDER BY sort_order,id")
        .all() as ChapterRow[];
      return { items: rows.map(view) };
    },
  );

  app.put<{ Body: { chapterIds: string[] } }>(
    "/api/v1/admin/chapters/order",
    {
      schema: {
        tags: ["admin-chapters"],
        body: {
          type: "object",
          additionalProperties: false,
          required: ["chapterIds"],
          properties: {
            chapterIds: {
              type: "array",
              uniqueItems: true,
              items: { type: "string", minLength: 1, maxLength: 128 },
            },
          },
        },
      },
    },
    async (request, reply) => {
      if (!requireAdmin(request, reply, database)) return reply;
      const rows = database
        .prepare("SELECT id,status,sort_order FROM chapters")
        .all() as { id: string; status: string; sort_order: number }[];
      const ids = request.body.chapterIds;
      if (
        rows.length !== ids.length ||
        ids.some((id) => !rows.some((row) => row.id === id))
      )
        return reply.code(400).send({
          code: "INVALID_CHAPTER_ORDER",
          message: "Provide every chapter exactly once",
          requestId: request.id,
        });
      if (rows.some((row) => row.status !== "draft"))
        return reply.code(409).send({
          code: "CHAPTER_LOCKED",
          message: "Only draft chapters can be reordered",
          requestId: request.id,
        });
      database.transaction(() => {
        const update = database.prepare(
          "UPDATE chapters SET sort_order=? WHERE id=?",
        );
        const offset = Math.max(0, ...rows.map((row) => row.sort_order));
        ids.forEach((id, index) => update.run(offset + index + 1, id));
        ids.forEach((id, index) => update.run(index + 1, id));
      })();
      return { chapterIds: ids };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/admin/chapters/:id",
    { schema: { tags: ["admin-chapters"], params: paramsSchema } },
    async (request, reply) => {
      if (!requireAdmin(request, reply, database)) return reply;
      const row = database
        .prepare("SELECT * FROM chapters WHERE id=?")
        .get(request.params.id) as ChapterRow | undefined;
      if (!row)
        return reply.code(404).send({
          code: "NOT_FOUND",
          message: "Chapter not found",
          requestId: request.id,
        });
      const levels = database
        .prepare(
          "SELECT level_id AS levelId,position,status,classic_sequence AS classicSequence FROM chapter_levels WHERE chapter_id=? ORDER BY position",
        )
        .all(row.id);
      return { ...view(row), levels };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/admin/chapters/:id/publish-preview",
    { schema: { tags: ["admin-chapters"], params: paramsSchema } },
    async (request, reply) => {
      if (!requireAdmin(request, reply, database)) return reply;
      const chapter = database
        .prepare("SELECT * FROM chapters WHERE id=?")
        .get(request.params.id) as ChapterRow | undefined;
      if (!chapter)
        return reply.code(404).send({
          code: "NOT_FOUND",
          message: "Chapter not found",
          requestId: request.id,
        });
      const rows = database
        .prepare(
          `SELECT cl.position,cl.level_id AS levelId,cl.status AS mappingStatus,
        l.size,l.status AS levelStatus,l.rule_version AS ruleVersion
        FROM chapter_levels cl JOIN levels l ON l.id=cl.level_id
        WHERE cl.chapter_id=? ORDER BY cl.position`,
        )
        .all(chapter.id) as {
        position: number;
        levelId: string;
        mappingStatus: string;
        size: number;
        levelStatus: string;
        ruleVersion: number;
      }[];
      const blockers: string[] = [];
      if (chapter.status !== "draft") blockers.push("CHAPTER_NOT_DRAFT");
      if (rows.length === 0) blockers.push("CHAPTER_EMPTY");
      if (rows.some((row) => row.levelStatus === "offline"))
        blockers.push("LEVEL_OFFLINE");
      if (rows.some((row) => row.mappingStatus !== "draft"))
        blockers.push("MAPPING_ALREADY_PUBLISHED");
      // Difficulty analysis currently returns level=null; never claim publishing readiness.
      blockers.push("DIFFICULTY_UNCALIBRATED");
      const nextSequence = (
        database
          .prepare(
            "SELECT COALESCE(MAX(classic_sequence),0)+1 AS n FROM chapter_levels",
          )
          .get() as { n: number }
      ).n;
      return {
        chapterId: chapter.id,
        name: chapter.name,
        count: rows.length,
        proposedStartSequence: nextSequence,
        canPublish: false,
        blockers,
        items: rows.map((row, index) => ({
          ...row,
          proposedSequence: nextSequence + index,
        })),
      };
    },
  );

  app.post<{ Params: { id: string }; Body: { size: number; count: number } }>(
    "/api/v1/admin/chapters/:id/levels/append",
    {
      schema: {
        tags: ["admin-chapters"],
        params: paramsSchema,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["size", "count"],
          properties: {
            size: { type: "integer", minimum: 4, maximum: 10 },
            count: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
      },
    },
    async (request, reply) => {
      if (!requireAdmin(request, reply, database)) return reply;
      const chapter = database
        .prepare("SELECT status FROM chapters WHERE id=?")
        .get(request.params.id) as { status: string } | undefined;
      if (!chapter)
        return reply.code(404).send({
          code: "NOT_FOUND",
          message: "Chapter not found",
          requestId: request.id,
        });
      if (chapter.status !== "draft")
        return reply.code(409).send({
          code: "CHAPTER_LOCKED",
          message: "Only draft chapters can be changed",
          requestId: request.id,
        });
      const existing = (
        database
          .prepare(
            "SELECT COUNT(*) AS n FROM chapter_levels WHERE chapter_id=?",
          )
          .get(request.params.id) as { n: number }
      ).n;
      if (existing + request.body.count > 100)
        return reply.code(400).send({
          code: "CHAPTER_CAPACITY",
          message: "Chapter draft limit is 100 levels",
          requestId: request.id,
        });
      const candidates = database
        .prepare(
          `SELECT l.id FROM levels l LEFT JOIN chapter_levels cl ON cl.level_id=l.id
        WHERE l.size=? AND l.status='draft' AND cl.id IS NULL
        ORDER BY l.created_at,l.id LIMIT ?`,
        )
        .all(request.body.size, request.body.count) as { id: string }[];
      if (candidates.length < request.body.count)
        return reply.code(409).send({
          code: "INSUFFICIENT_LEVELS",
          message: "Not enough unassigned draft levels",
          available: candidates.length,
          requestId: request.id,
        });
      database.transaction(() => {
        const insert = database.prepare(
          "INSERT INTO chapter_levels(id,chapter_id,level_id,position,status) VALUES (?,?,?,?,'draft')",
        );
        candidates.forEach((item, index) =>
          insert.run(
            randomUUID(),
            request.params.id,
            item.id,
            existing + index + 1,
          ),
        );
      })();
      return {
        chapterId: request.params.id,
        addedLevelIds: candidates.map((item) => item.id),
      };
    },
  );

  app.put<{
    Params: { id: string };
    Body: { name: string; coverUrl?: string; recommendedThemeId?: string };
  }>(
    "/api/v1/admin/chapters/:id",
    {
      schema: {
        tags: ["admin-chapters"],
        params: paramsSchema,
        body: chapterBodySchema,
      },
    },
    async (request, reply) => {
      if (!requireAdmin(request, reply, database)) return reply;
      try {
        const changed = database
          .prepare(
            "UPDATE chapters SET name=?,cover_url=?,recommended_theme_id=? WHERE id=? AND status='draft'",
          )
          .run(
            request.body.name.trim(),
            request.body.coverUrl || null,
            request.body.recommendedThemeId || null,
            request.params.id,
          );
        if (changed.changes === 1)
          return { id: request.params.id, status: "draft" };
      } catch (error) {
        if (error instanceof Error && error.message.includes("UNIQUE"))
          return reply.code(409).send({
            code: "DUPLICATE_CHAPTER",
            message: "Chapter name already exists",
            requestId: request.id,
          });
        throw error;
      }
      const exists = database
        .prepare("SELECT 1 FROM chapters WHERE id=?")
        .get(request.params.id);
      return reply.code(exists ? 409 : 404).send({
        code: exists ? "CHAPTER_LOCKED" : "NOT_FOUND",
        message: exists
          ? "Published chapter cannot be edited"
          : "Chapter not found",
        requestId: request.id,
      });
    },
  );

  app.put<{ Params: { id: string }; Body: { levelIds: string[] } }>(
    "/api/v1/admin/chapters/:id/levels",
    {
      schema: {
        tags: ["admin-chapters"],
        params: paramsSchema,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["levelIds"],
          properties: {
            levelIds: {
              type: "array",
              maxItems: 100,
              uniqueItems: true,
              items: { type: "string", minLength: 1, maxLength: 128 },
            },
          },
        },
      },
    },
    async (request, reply) => {
      if (!requireAdmin(request, reply, database)) return reply;
      const chapter = database
        .prepare("SELECT status FROM chapters WHERE id=?")
        .get(request.params.id) as { status: string } | undefined;
      if (!chapter)
        return reply.code(404).send({
          code: "NOT_FOUND",
          message: "Chapter not found",
          requestId: request.id,
        });
      if (chapter.status !== "draft")
        return reply.code(409).send({
          code: "CHAPTER_LOCKED",
          message: "Published chapter cannot be reordered",
          requestId: request.id,
        });
      try {
        database.transaction(() => {
          database
            .prepare("DELETE FROM chapter_levels WHERE chapter_id=?")
            .run(request.params.id);
          const exists = database.prepare("SELECT 1 FROM levels WHERE id=?");
          const assigned = database.prepare(
            "SELECT 1 FROM chapter_levels WHERE level_id=?",
          );
          const insert = database.prepare(
            "INSERT INTO chapter_levels(id,chapter_id,level_id,position,status) VALUES (?,?,?,?,'draft')",
          );
          for (const [index, levelId] of request.body.levelIds.entries()) {
            if (!exists.get(levelId)) throw new Error("LEVEL_NOT_FOUND");
            if (assigned.get(levelId))
              throw new Error("LEVEL_ALREADY_ASSIGNED");
            insert.run(randomUUID(), request.params.id, levelId, index + 1);
          }
        })();
      } catch (error) {
        const reason = error instanceof Error ? error.message : "";
        if (reason === "LEVEL_NOT_FOUND" || reason === "LEVEL_ALREADY_ASSIGNED")
          return reply.code(reason === "LEVEL_NOT_FOUND" ? 404 : 409).send({
            code: reason,
            message:
              reason === "LEVEL_NOT_FOUND"
                ? "Level not found"
                : "Level is assigned to another chapter",
            requestId: request.id,
          });
        if (reason.includes("published classic mapping immutable"))
          return reply.code(409).send({
            code: "CHAPTER_LOCKED",
            message: "Published mapping cannot be changed",
            requestId: request.id,
          });
        throw error;
      }
      return { chapterId: request.params.id, levelIds: request.body.levelIds };
    },
  );
}
