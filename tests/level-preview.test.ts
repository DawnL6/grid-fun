import { describe, expect, it } from "vitest";
import { buildApp } from "../apps/server/src/app";
import { createAdmin } from "../apps/server/src/auth/admin";
import {
  openDatabase,
  seedDevelopmentSample,
} from "../apps/server/src/db/database";

describe("administrator level preview", () => {
  it("reveals the answer only to an authenticated preview request", async () => {
    const { raw } = openDatabase(":memory:");
    seedDevelopmentSample(raw);
    const app = await buildApp({ database: raw });
    try {
      const path = "/api/v1/admin/levels/dev-tutorial-4x4";
      expect(
        (await app.inject({ method: "GET", url: `${path}/preview` }))
          .statusCode,
      ).toBe(401);
      await createAdmin(raw, "owner", "a-strong-test-password-26");
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/login",
        payload: { username: "owner", password: "a-strong-test-password-26" },
      });
      const headers = { authorization: `Bearer ${login.json().token}` };
      const detail = await app.inject({ method: "GET", url: path, headers });
      expect(detail.statusCode).toBe(200);
      expect(detail.body).not.toContain("solution");
      const preview = await app.inject({
        method: "GET",
        url: `${path}/preview`,
        headers,
      });
      expect(preview.statusCode).toBe(200);
      expect(preview.json()).toMatchObject({
        id: "dev-tutorial-4x4",
        size: 4,
        difficulty: { solutionCount: 1, exhaustive: true, level: null },
      });
      expect(preview.json().solution).toHaveLength(4);
    } finally {
      await app.close();
      raw.close();
    }
  });

  it("checks trial placements without saving a game or revealing the answer", async () => {
    const { raw } = openDatabase(":memory:");
    seedDevelopmentSample(raw);
    const app = await buildApp({ database: raw });
    try {
      await createAdmin(raw, "owner", "a-strong-test-password-26");
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/login",
        payload: { username: "owner", password: "a-strong-test-password-26" },
      });
      const headers = { authorization: `Bearer ${login.json().token}` };
      const url = "/api/v1/admin/levels/dev-tutorial-4x4/play-check";
      const check = (positions: { row: number; column: number }[]) =>
        app.inject({ method: "POST", url, headers, payload: { positions } });
      expect(
        (await app.inject({ method: "POST", url, payload: { positions: [] } }))
          .statusCode,
      ).toBe(401);
      expect((await check([])).json()).toMatchObject({
        complete: false,
        placed: 0,
        required: 4,
        conflicts: [],
      });
      expect(
        (
          await check([
            { row: 0, column: 0 },
            { row: 0, column: 1 },
          ])
        ).json().conflicts[0].rules,
      ).toContain("row");
      expect((await check([{ row: 4, column: 0 }])).statusCode).toBe(422);
      expect(
        (
          await check([
            { row: 0, column: 2 },
            { row: 1, column: 0 },
            { row: 2, column: 3 },
            { row: 3, column: 1 },
          ])
        ).json(),
      ).toMatchObject({ complete: true, placed: 4, conflicts: [] });
      expect(
        raw.prepare("SELECT COUNT(*) AS n FROM game_sessions").get(),
      ).toMatchObject({ n: 0 });
    } finally {
      await app.close();
      raw.close();
    }
  });
});
