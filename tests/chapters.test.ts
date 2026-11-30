import { describe, expect, it } from "vitest";
import { buildApp } from "../apps/server/src/app";
import { createAdmin } from "../apps/server/src/auth/admin";
import {
  openDatabase,
  seedDevelopmentSample,
} from "../apps/server/src/db/database";

describe("chapter draft mapping", () => {
  it("appends draft candidates by size atomically and reports publication blockers", async () => {
    const { raw } = openDatabase(":memory:");
    seedDevelopmentSample(raw);
    raw.exec(`INSERT INTO levels
      (id,size,regions_json,solution_json,star_rules_json,rule_version,status,locked,created_at)
      SELECT 'candidate-2',size,regions_json,solution_json,star_rules_json,rule_version,'draft',0,created_at+1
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
      const created = await app.inject({
        method: "POST",
        url: "/api/v1/admin/chapters",
        headers,
        payload: { name: "候选章" },
      });
      const id = created.json().id as string;
      const append = (size: number, count: number) =>
        app.inject({
          method: "POST",
          url: `/api/v1/admin/chapters/${id}/levels/append`,
          headers,
          payload: { size, count },
        });
      expect((await append(4, 3)).statusCode).toBe(409);
      expect(
        (
          raw.prepare("SELECT COUNT(*) AS n FROM chapter_levels").get() as {
            n: number;
          }
        ).n,
      ).toBe(0);
      const added = await append(4, 2);
      expect(added.statusCode).toBe(200);
      expect(added.json().addedLevelIds).toEqual([
        "dev-tutorial-4x4",
        "candidate-2",
      ]);
      expect((await append(4, 1)).statusCode).toBe(409);
      const preview = await app.inject({
        method: "GET",
        url: `/api/v1/admin/chapters/${id}/publish-preview`,
        headers,
      });
      expect(preview.statusCode).toBe(200);
      expect(preview.json()).toMatchObject({
        count: 2,
        proposedStartSequence: 1,
        canPublish: false,
      });
      expect(preview.json().blockers).toContain("DIFFICULTY_UNCALIBRATED");
      expect(
        (
          await app.inject({
            method: "GET",
            url: `/api/v1/admin/chapters/${id}/publish-preview`,
          })
        ).statusCode,
      ).toBe(401);
    } finally {
      await app.close();
      raw.close();
    }
  });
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
      const second = await app.inject({
        method: "POST",
        url: base,
        headers,
        payload: { name: "第二章" },
      });
      const secondId = second.json().id as string;
      expect(
        (
          await app.inject({
            method: "PUT",
            url: `${base}/order`,
            headers,
            payload: { chapterIds: [secondId, id] },
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (await app.inject({ method: "GET", url: base, headers }))
          .json()
          .items.map((item: { id: string }) => item.id),
      ).toEqual([secondId, id]);
      expect(
        (
          await app.inject({
            method: "PUT",
            url: `${base}/order`,
            headers,
            payload: { chapterIds: [id] },
          })
        ).statusCode,
      ).toBe(400);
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
      raw
        .prepare(
          "UPDATE levels SET status='published',locked=1 WHERE id='second-level'",
        )
        .run();
      expect(
        (await app.inject({ method: "GET", url: "/api/v1/chapters" }))
          .json()
          .items.map((item: { id: string }) => item.id),
      ).toEqual([id]);
      const catalog = await app.inject({
        method: "GET",
        url: `/api/v1/classic/levels?chapterId=${id}`,
      });
      expect(catalog.statusCode).toBe(200);
      expect(catalog.json().total).toBe(1);
      expect(catalog.body).not.toContain("solution");
      expect(catalog.json().items[0].id).toBe("second-level");
      expect(
        (
          await app.inject({
            method: "GET",
            url: `/api/v1/classic/levels?chapterId=${id}&page=2&pageSize=1`,
          })
        ).json().items,
      ).toEqual([]);
      expect(
        (
          await app.inject({
            method: "PUT",
            url: `${base}/order`,
            headers,
            payload: { chapterIds: [id, secondId] },
          })
        ).statusCode,
      ).toBe(409);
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
