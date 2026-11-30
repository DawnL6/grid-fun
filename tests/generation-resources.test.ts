import { describe, expect, it } from "vitest";
import { canStartGeneration } from "../apps/server/src/jobs/resources";

describe("generation admission limits", () => {
  it("keeps new jobs queued when API memory or event-loop delay reaches the limit", () => {
    expect(canStartGeneration(100 * 1024 * 1024, 10)).toBe(true);
    expect(canStartGeneration(512 * 1024 * 1024, 10)).toBe(false);
    expect(canStartGeneration(100 * 1024 * 1024, 200)).toBe(false);
  });
});
