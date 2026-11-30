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
});
