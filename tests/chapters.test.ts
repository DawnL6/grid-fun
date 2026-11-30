import { describe, expect, it } from "vitest";
import { buildApp } from "../apps/server/src/app";
import { createAdmin } from "../apps/server/src/auth/admin";
import {
  openDatabase,
  seedDevelopmentSample,
} from "../apps/server/src/db/database";

describe("chapter draft mapping", () => {
  it("reorders drafts atomically and protects published classic mappings", async () => {
    const { raw } = openDatabase(":memory:");
    seedDevelopmentSample(raw);
    raw.exec(`INSERT INTO levels
      (id,size,regions_json,solution_json,star_rules_json,rule_version,status,locked,created_at)
      SELECT 'second-level',size,regions_json,solution_json,star_rules_json,rule_version,'draft',0,created_at
      FROM levels WHERE id='dev-tutorial-4x4'`);
    const app = await buildApp({ database: raw });
    try {
      await createAdmin(raw, "owner", "a-strong-test-password-26");
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/login",
        payload: { username: "owner", password: "a-strong-test-password-26" },
      });
      const headers = { authorization: `Bearer ${login.json().token}` };
      const base = "/api/v1/admin/chapters";
      expect((await app.inject({ method: "GET", url: base })).statusCode).toBe(
        401,
      );
      const created = await app.inject({
        method: "POST",
        url: base,
        headers,
        payload: { name: "第一章" },
      });
      expect(created.statusCode).toBe(201);
      const id = created.json().id as string;
      expect(
        (
          await app.inject({
            method: "POST",
            url: base,
            headers,
            payload: { name: "第一章" },
          })
        ).statusCode,
      ).toBe(409);
      const assign = (levelIds: string[]) =>
        app.inject({
          method: "PUT",
          url: `${base}/${id}/levels`,
          headers,
          payload: { levelIds },
        });
      expect(
        (await assign(["dev-tutorial-4x4", "second-level"])).statusCode,
      ).toBe(200);
      expect((await assign(["second-level", "missing"])).statusCode).toBe(404);
      expect(
        (await assign(["second-level", "dev-tutorial-4x4"])).statusCode,
      ).toBe(200);
      const detail = await app.inject({
        method: "GET",
        url: `${base}/${id}`,
        headers,
      });
      expect(
        detail.json().levels.map((item: { levelId: string }) => item.levelId),
      ).toEqual(["second-level", "dev-tutorial-4x4"]);
      raw
        .prepare(
          "UPDATE chapter_levels SET status='published',classic_sequence=1,published_at=? WHERE level_id='second-level'",
        )
        .run(Date.now());
      expect((await assign([])).statusCode).toBe(409);
      expect(
        raw
          .prepare(
            "SELECT COUNT(*) AS n FROM chapter_levels WHERE chapter_id=?",
          )
          .get(id),
      ).toMatchObject({ n: 2 });
      expect(() =>
        raw
          .prepare("DELETE FROM chapter_levels WHERE level_id='second-level'")
          .run(),
      ).toThrow(/immutable/);
      raw.prepare("UPDATE chapters SET status='published' WHERE id=?").run(id);
      expect(
        (
          await app.inject({
            method: "PUT",
            url: `${base}/${id}`,
            headers,
            payload: { name: "新名字" },
          })
        ).statusCode,
      ).toBe(409);
    } finally {
      await app.close();
      raw.close();
    }
  });
});
