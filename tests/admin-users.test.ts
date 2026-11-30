import { describe, expect, it } from "vitest";
import { buildApp } from "../apps/server/src/app";
import { createAdmin } from "../apps/server/src/auth/admin";
import {
  openDatabase,
  seedDevelopmentSample,
} from "../apps/server/src/db/database";

describe("admin user lookup", () => {
  it("filters users and returns progress without exposing WeChat identity or saves", async () => {
    const { raw } = openDatabase(":memory:");
    seedDevelopmentSample(raw);
    raw
      .prepare(
        "INSERT INTO users(id,wechat_openid,player_code,status,created_at) VALUES (?,?,?,?,?)",
      )
      .run("user-one", "private-wechat-openid", "GF001", "active", 1000);
    raw
      .prepare(
        "INSERT INTO users(id,player_code,status,created_at) VALUES (?,?,?,?)",
      )
      .run("user-two", "GF002", "disabled", 2000);
    raw
      .prepare(
        "INSERT INTO user_assets(user_id,coins,energy,hints) VALUES (?,?,?,?)",
      )
      .run("user-one", 10, 5, 2);
    raw
      .prepare(
        "INSERT INTO user_puzzle_progress(user_id,level_id,best_stars,best_duration_seconds) VALUES (?,?,?,?)",
      )
      .run("user-one", "dev-tutorial-4x4", 2, 42);
    raw
      .prepare(
        "INSERT INTO game_sessions(id,user_id,level_id,mode,rule_version,state,started_at) VALUES (?,?,?,?,?,?,?)",
      )
      .run(
        "session-one",
        "user-one",
        "dev-tutorial-4x4",
        "classic",
        1,
        "completed",
        1000,
      );
    raw
      .prepare(
        "INSERT INTO game_records(id,session_id,user_id,stars,duration_seconds,error_count,completed_at) VALUES (?,?,?,?,?,?,?)",
      )
      .run("record-one", "session-one", "user-one", 2, 42, 1, 2000);
    const app = await buildApp({ database: raw });
    try {
      expect(
        (await app.inject({ method: "GET", url: "/api/v1/admin/users" }))
          .statusCode,
      ).toBe(401);
      await createAdmin(raw, "owner", "a-strong-test-password-26");
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/login",
        payload: { username: "owner", password: "a-strong-test-password-26" },
      });
      const headers = { authorization: `Bearer ${login.json().token}` };
      const list = await app.inject({
        method: "GET",
        url: "/api/v1/admin/users?keyword=GF00&status=active&page=1&pageSize=1",
        headers,
      });
      expect(list.statusCode).toBe(200);
      expect(list.json()).toMatchObject({ total: 1, page: 1, pageSize: 1 });
      expect(list.json().items[0]).toMatchObject({
        playerCode: "GF001",
        hasWechat: true,
        completedLevels: 1,
        recordCount: 1,
      });
      expect(list.body).not.toContain("private-wechat-openid");
      const detail = await app.inject({
        method: "GET",
        url: "/api/v1/admin/users/user-one",
        headers,
      });
      expect(detail.statusCode).toBe(200);
      expect(detail.json()).toMatchObject({
        assets: { coins: 10, energy: 5, hints: 2 },
        activeSaves: 0,
        records: { total: 1 },
      });
      expect(detail.json().records.items[0]).toMatchObject({
        mode: "classic",
        stars: 2,
        durationSeconds: 42,
      });
      expect(detail.body).not.toContain("private-wechat-openid");
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/v1/admin/users/unknown",
            headers,
          })
        ).statusCode,
      ).toBe(404);
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/v1/admin/users?pageSize=101",
            headers,
          })
        ).statusCode,
      ).toBe(400);
    } finally {
      await app.close();
      raw.close();
    }
  });
});
