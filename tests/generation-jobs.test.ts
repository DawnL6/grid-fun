import { describe, expect, it } from "vitest";
import { buildApp } from "../apps/server/src/app";
import { createAdmin } from "../apps/server/src/auth/admin";
import { openDatabase } from "../apps/server/src/db/database";
import { GenerationJobRunner } from "../apps/server/src/jobs/runner";

describe("persistent generation queue", () => {
  it("snapshots a template and enforces queued job transitions", async () => {
    const { raw } = openDatabase(":memory:");
    const app = await buildApp({ database: raw });
    try {
      await createAdmin(raw, "owner", "a-strong-test-password-26");
      const login = await app.inject({
        method: "POST",
        url: "/api/v1/admin/auth/login",
        payload: { username: "owner", password: "a-strong-test-password-26" },
      });
      const headers = { authorization: `Bearer ${login.json().token}` };
      const config = {
        size: 4,
        targetDifficulty: 1,
        durationSeconds: 120,
        errorLimit: 2,
      };
      const template = await app.inject({
        method: "POST",
        url: "/api/v1/admin/level-templates",
        headers,
        payload: { name: "queue-test", config },
      });
      expect(template.statusCode).toBe(201);
      const templateId = template.json().id as string;
      const unauthenticated = await app.inject({
        method: "POST",
        url: "/api/v1/admin/generation-jobs",
        payload: { templateId, maxAttempts: 10 },
      });
      expect(unauthenticated.statusCode).toBe(401);
      const invalid = await app.inject({
        method: "POST",
        url: "/api/v1/admin/generation-jobs",
        headers,
        payload: { templateId, maxAttempts: 0 },
      });
      expect(invalid.statusCode).toBe(400);
      const created = await app.inject({
        method: "POST",
        url: "/api/v1/admin/generation-jobs",
        headers,
        payload: { templateId, maxAttempts: 10 },
      });
      expect(created.statusCode).toBe(201);
      const id = created.json().id as string;
      const update = await app.inject({
        method: "PUT",
        url: `/api/v1/admin/level-templates/${templateId}`,
        headers,
        payload: {
          name: "queue-test",
          config: { ...config, size: 5 },
          version: 1,
        },
      });
      expect(update.statusCode).toBe(200);
      const detail = await app.inject({
        method: "GET",
        url: `/api/v1/admin/generation-jobs/${id}`,
        headers,
      });
      expect(detail.json()).toMatchObject({
        status: "queued",
        templateVersion: 1,
        config,
        attempted: 0,
        accepted: 0,
      });
      const action = (name: string) =>
        app.inject({
          method: "POST",
          url: `/api/v1/admin/generation-jobs/${id}/actions`,
          headers,
          payload: { action: name },
        });
      expect((await action("pause")).json().status).toBe("paused");
      expect((await action("pause")).statusCode).toBe(409);
      expect((await action("resume")).json().status).toBe("queued");
      expect((await action("pause")).json().status).toBe("paused");
      expect((await action("cancel")).json().status).toBe("cancelled");
      expect((await action("resume")).statusCode).toBe(409);
      raw
        .prepare(
          "UPDATE generation_jobs SET status='failed',attempted=7,accepted=2,failure_reason='test failure' WHERE id=?",
        )
        .run(id);
      expect((await action("retry")).json().status).toBe("queued");
      expect(
        raw
          .prepare(
            "SELECT attempted,accepted,failure_reason FROM generation_jobs WHERE id=?",
          )
          .get(id),
      ).toMatchObject({ attempted: 0, accepted: 0, failure_reason: null });
      raw
        .prepare("UPDATE generation_jobs SET status='running' WHERE id=?")
        .run(id);
      expect((await action("pause")).json().status).toBe("paused");
      raw
        .prepare("UPDATE generation_jobs SET status='running' WHERE id=?")
        .run(id);
      expect((await action("cancel")).json().status).toBe("cancelled");
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/v1/admin/generation-jobs",
            headers,
          })
        ).json(),
      ).toMatchObject({ total: 1 });
    } finally {
      await app.close();
      raw.close();
    }
  });
});

describe("generation runner recovery", () => {
  it("marks interrupted running jobs failed so they can be retried explicitly", async () => {
    const { raw } = openDatabase(":memory:");
    const now = Date.now();
    const config = JSON.stringify({
      size: 4,
      targetDifficulty: 1,
      durationSeconds: 120,
      errorLimit: 2,
    });
    raw
      .prepare(
        "INSERT INTO level_templates(id,name,config_json,version,status,created_at) VALUES ('t','test',?,1,'draft',?)",
      )
      .run(config, now);
    raw
      .prepare(
        "INSERT INTO generation_jobs(id,template_id,template_version,config_json,status,max_attempts,created_at,updated_at) VALUES ('j','t',1,?,'running',10,?,?)",
      )
      .run(config, now, now);
    const runner = new GenerationJobRunner(raw, "/unused/worker.js");
    try {
      runner.start();
      expect(
        raw
          .prepare(
            "SELECT status,failure_reason FROM generation_jobs WHERE id='j'",
          )
          .get(),
      ).toMatchObject({
        status: "failed",
        failure_reason: "interrupted by service restart",
      });
    } finally {
      await runner.stop();
      raw.close();
    }
  });
});
