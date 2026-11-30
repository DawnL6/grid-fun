import type Database from "better-sqlite3";
import type { FastifyInstance } from "fastify";
import { requireAdmin } from "../auth/routes.js";
import {
  persistValidatedDraft,
  validateLevelDraft,
  type DraftInput,
  type ValidatedDraft,
} from "./service.js";

type ExportRow = {
  id: string;
  regions_json: string;
  star_rules_json: string;
};
type ImportItem = DraftInput & { sourceId?: string };

class ImportRejected extends Error {
  constructor(
    readonly index: number,
    readonly status: 409 | 422,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function registerLevelTransferRoutes(
  app: FastifyInstance,
  database: Database.Database,
) {
  app.post<{ Body: { ids: string[] } }>(
    "/api/v1/admin/levels/export",
    {
      schema: {
        tags: ["admin-levels"],
        body: {
          type: "object",
          additionalProperties: false,
          required: ["ids"],
          properties: {
            ids: {
              type: "array",
              minItems: 1,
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
      const get = database.prepare(
        "SELECT id,regions_json,star_rules_json FROM levels WHERE id=?",
      );
      const rows = request.body.ids.map(
        (id) => get.get(id) as ExportRow | undefined,
      );
      if (rows.some((row) => !row))
        return reply.code(404).send({
          code: "LEVEL_NOT_FOUND",
          message: "One or more levels were not found",
          requestId: request.id,
        });
      return {
        schemaVersion: 1,
        items: (rows as ExportRow[]).map((row) => ({
          sourceId: row.id,
          regions: JSON.parse(row.regions_json),
          starRules: JSON.parse(row.star_rules_json),
        })),
      };
    },
  );

  app.post<{ Body: { schemaVersion: 1; items: ImportItem[] } }>(
    "/api/v1/admin/levels/import",
    {
      schema: {
        tags: ["admin-levels"],
        body: {
          type: "object",
          additionalProperties: false,
          required: ["schemaVersion", "items"],
          properties: {
            schemaVersion: { type: "integer", const: 1 },
            items: {
              type: "array",
              minItems: 1,
              maxItems: 100,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["regions", "starRules"],
                properties: {
                  sourceId: { type: "string", maxLength: 128 },
                  regions: { type: "array", minItems: 4, maxItems: 10 },
                  starRules: { type: "object" },
                },
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      if (!requireAdmin(request, reply, database)) return reply;
      const created: { id: string; size: number; sourceId?: string }[] = [];
      try {
        const validated: ValidatedDraft[] = [];
        const deadline = Date.now() + 30000;
        for (const [index, item] of request.body.items.entries()) {
          if (Date.now() >= deadline)
            throw new ImportRejected(
              index,
              422,
              "IMPORT_BUDGET",
              "Batch validation time budget exceeded",
            );
          const result = validateLevelDraft({
            regions: item.regions,
            starRules: item.starRules,
          });
          if (!result.ok)
            throw new ImportRejected(
              index,
              result.status,
              result.code,
              result.message,
            );
          validated.push(result.draft);
          await new Promise<void>((resolve) =>
            globalThis.setImmediate(resolve),
          );
        }
        database.transaction(() => {
          for (const [index, draft] of validated.entries()) {
            const result = persistValidatedDraft(database, draft);
            if (!result.ok)
              throw new ImportRejected(
                index,
                result.status,
                result.code,
                result.message,
              );
            created.push({
              id: result.id,
              size: result.size,
              sourceId: request.body.items[index].sourceId,
            });
          }
        })();
      } catch (error) {
        if (error instanceof ImportRejected)
          return reply.code(error.status).send({
            code: error.code,
            message: `Item ${error.index + 1}: ${error.message}`,
            itemIndex: error.index,
            requestId: request.id,
          });
        throw error;
      }
      return reply.code(201).send({ created });
    },
  );
}
