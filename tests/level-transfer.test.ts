import { describe, expect, it } from "vitest";
import { buildApp } from "../apps/server/src/app";
import { createAdmin } from "../apps/server/src/auth/admin";
import {
  openDatabase,
  seedDevelopmentSample,
} from "../apps/server/src/db/database";

async function authorized(database: ReturnType<typeof openDatabase>["raw"]) {
  const app = await buildApp({ database });
  await createAdmin(database, "owner", "a-strong-test-password-26");
  const login = await app.inject({
    method: "POST",
    url: "/api/v1/admin/auth/login",
    payload: { username: "owner", password: "a-strong-test-password-26" },
  });
  return { app, headers: { authorization: `Bearer ${login.json().token}` } };
}

describe("level JSON transfer", () => {
  it("round-trips into draft after revalidation, without exporting the answer", async () => {
    const source = openDatabase(":memory:");
    const target = openDatabase(":memory:");
    seedDevelopmentSample(source.raw);
    const first = await authorized(source.raw);
    const second = await authorized(target.raw);
    try {
      const url = "/api/v1/admin/levels/export";
      expect(
        (
          await first.app.inject({
            method: "POST",
            url,
            payload: { ids: ["dev-tutorial-4x4"] },
          })
        ).statusCode,
      ).toBe(401);
      const exported = await first.app.inject({
        method: "POST",
        url,
        headers: first.headers,
        payload: { ids: ["dev-tutorial-4x4"] },
      });
      expect(exported.statusCode).toBe(200);
      expect(exported.body).not.toContain("solution");
      const document = exported.json();
      expect(document).toMatchObject({
        schemaVersion: 1,
        items: [{ sourceId: "dev-tutorial-4x4" }],
      });
      const rejectedBatch = await second.app.inject({
        method: "POST",
        url: "/api/v1/admin/levels/import",
        headers: second.headers,
        payload: { ...document, items: [document.items[0], document.items[0]] },
      });
      expect(rejectedBatch.statusCode).toBe(409);
      expect(rejectedBatch.json().itemIndex).toBe(1);
      expect(
        target.raw.prepare("SELECT COUNT(*) AS n FROM levels").get(),
      ).toMatchObject({ n: 0 });
      const imported = await second.app.inject({
        method: "POST",
        url: "/api/v1/admin/levels/import",
        headers: second.headers,
        payload: document,
      });
      expect(imported.statusCode).toBe(201);
      const row = target.raw
        .prepare(
          "SELECT regions_json,star_rules_json,status,solution_json FROM levels",
        )
        .get() as {
        regions_json: string;
        star_rules_json: string;
        status: string;
        solution_json: string;
      };
      expect(row.status).toBe("draft");
      expect(JSON.parse(row.regions_json)).toEqual(document.items[0].regions);
      expect(JSON.parse(row.star_rules_json)).toEqual(
        document.items[0].starRules,
      );
      expect(JSON.parse(row.solution_json)).toHaveLength(4);
      const duplicateBatch = await second.app.inject({
        method: "POST",
        url: "/api/v1/admin/levels/import",
        headers: second.headers,
        payload: document,
      });
      expect(duplicateBatch.statusCode).toBe(409);
      expect(
        target.raw.prepare("SELECT COUNT(*) AS n FROM levels").get(),
      ).toMatchObject({ n: 1 });
    } finally {
      await first.app.close();
      await second.app.close();
      source.raw.close();
      target.raw.close();
    }
  });
});
