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
