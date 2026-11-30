import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { requireAdmin } from "../auth/routes.js";

type Template = {
  id: string;
  version: number;
  status: string;
  config_json: string;
};
type JobRow = {
  id: string;
  template_id: string;
  template_version: number;
  config_json: string;
  status: string;
  max_attempts: number;
  attempted: number;
  accepted: number;
  rejected_multiple: number;
  rejected_no_solution: number;
  rejected_duplicate: number;
  rejected_budget: number;
  stop_reason: string | null;
  generator_version: string;
  failure_reason: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  updated_at: number;
};

function view(row: JobRow) {
  return {
    id: row.id,
    templateId: row.template_id,
    templateVersion: row.template_version,
    config: JSON.parse(row.config_json),
    status: row.status,
    maxAttempts: row.max_attempts,
    attempted: row.attempted,
    accepted: row.accepted,
    rejectedMultiple: row.rejected_multiple,
    rejectedNoSolution: row.rejected_no_solution,
    rejectedDuplicate: row.rejected_duplicate,
    rejectedBudget: row.rejected_budget,
    stopReason: row.stop_reason,
    generatorVersion: row.generator_version,
    failureReason: row.failure_reason,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    updatedAt: row.updated_at,
  };
}

const paramsSchema = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", minLength: 1, maxLength: 128 } },
} as const;

export function registerGenerationJobRoutes(
  app: FastifyInstance,
  database: Database.Database,
) {
  app.post<{ Body: { templateId: string; maxAttempts: number } }>(
    "/api/v1/admin/generation-jobs",
    {
      schema: {
        tags: ["admin-generation"],
        body: {
          type: "object",
          additionalProperties: false,
          required: ["templateId", "maxAttempts"],
          properties: {
            templateId: { type: "string", minLength: 1, maxLength: 128 },
            maxAttempts: { type: "integer", minimum: 1, maximum: 100000 },
          },
        },
      },
    },
    async (request, reply) => {
      if (!requireAdmin(request, reply, database)) return reply;
      const template = database
        .prepare(
          "SELECT id,version,status,config_json FROM level_templates WHERE id=?",
        )
        .get(request.body.templateId) as Template | undefined;
      if (!template || template.status === "archived")
        return reply.code(404).send({
          code: "TEMPLATE_NOT_FOUND",
          message: "Template not found or archived",
          requestId: request.id,
        });
      const id = randomUUID();
      const now = Date.now();
      database
        .prepare(
          `INSERT INTO generation_jobs
          (id,template_id,template_version,config_json,status,max_attempts,created_at,updated_at)
          VALUES (?,?,?,?,'queued',?,?,?)`,
        )
        .run(
          id,
          template.id,
          template.version,
          template.config_json,
          request.body.maxAttempts,
          now,
          now,
        );
      return reply.code(201).send({ id, status: "queued" });
    },
  );

  app.get<{ Querystring: { page?: number; pageSize?: number } }>(
    "/api/v1/admin/generation-jobs",
    {
      schema: {
        tags: ["admin-generation"],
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
      const page = request.query.page ?? 1;
      const pageSize = request.query.pageSize ?? 20;
      const total = (
        database.prepare("SELECT COUNT(*) AS n FROM generation_jobs").get() as {
          n: number;
        }
      ).n;
      const rows = database
        .prepare(
          "SELECT * FROM generation_jobs ORDER BY created_at DESC,id DESC LIMIT ? OFFSET ?",
        )
        .all(pageSize, (page - 1) * pageSize) as JobRow[];
      return { items: rows.map(view), total, page, pageSize };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/v1/admin/generation-jobs/:id",
    { schema: { tags: ["admin-generation"], params: paramsSchema } },
    async (request, reply) => {
      if (!requireAdmin(request, reply, database)) return reply;
      const row = database
        .prepare("SELECT * FROM generation_jobs WHERE id=?")
        .get(request.params.id) as JobRow | undefined;
      if (!row)
        return reply.code(404).send({
          code: "JOB_NOT_FOUND",
          message: "Generation job not found",
          requestId: request.id,
        });
      return view(row);
    },
  );

  app.post<{
    Params: { id: string };
    Body: { action: "pause" | "resume" | "cancel" | "retry" };
  }>(
    "/api/v1/admin/generation-jobs/:id/actions",
    {
      schema: {
        tags: ["admin-generation"],
        params: paramsSchema,
        body: {
          type: "object",
          additionalProperties: false,
          required: ["action"],
          properties: {
            action: {
              type: "string",
              enum: ["pause", "resume", "cancel", "retry"],
            },
          },
        },
      },
    },
    async (request, reply) => {
      if (!requireAdmin(request, reply, database)) return reply;
      const transitions = {
        pause: { from: ["queued", "running", "queued"], to: "paused" },
        resume: { from: ["paused", "paused", "paused"], to: "queued" },
        cancel: { from: ["queued", "paused", "running"], to: "cancelled" },
        retry: { from: ["failed", "failed", "failed"], to: "queued" },
      } as const;
      const transition = transitions[request.body.action];
      const result = database
        .prepare(
          `UPDATE generation_jobs SET status=?,updated_at=?,
          attempted=CASE WHEN ?='retry' THEN 0 ELSE attempted END,
          accepted=CASE WHEN ?='retry' THEN 0 ELSE accepted END,
          rejected_multiple=CASE WHEN ?='retry' THEN 0 ELSE rejected_multiple END,
          rejected_no_solution=CASE WHEN ?='retry' THEN 0 ELSE rejected_no_solution END,
          rejected_duplicate=CASE WHEN ?='retry' THEN 0 ELSE rejected_duplicate END,
          rejected_budget=CASE WHEN ?='retry' THEN 0 ELSE rejected_budget END,
          stop_reason=CASE WHEN ?='queued' THEN NULL ELSE stop_reason END,
          started_at=CASE WHEN ?='retry' THEN NULL ELSE started_at END,
          failure_reason=CASE WHEN ?='queued' THEN NULL ELSE failure_reason END,
          finished_at=CASE WHEN ?='cancelled' THEN ? ELSE NULL END
          WHERE id=? AND status IN (?,?,?)`,
        )
        .run(
          transition.to,
          Date.now(),
          request.body.action,
          request.body.action,
          request.body.action,
          request.body.action,
          request.body.action,
          request.body.action,
          transition.to,
          request.body.action,
          transition.to,
          transition.to,
          Date.now(),
          request.params.id,
          ...transition.from,
        );
      if (result.changes !== 1) {
        const exists = database
          .prepare("SELECT 1 FROM generation_jobs WHERE id=?")
          .get(request.params.id);
        return reply.code(exists ? 409 : 404).send({
          code: exists ? "INVALID_JOB_TRANSITION" : "JOB_NOT_FOUND",
          message: exists
            ? "Job state does not allow this action"
            : "Generation job not found",
          requestId: request.id,
        });
      }
      return { id: request.params.id, status: transition.to };
    },
  );
}
