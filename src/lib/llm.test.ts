import { describe, expect, it } from "vitest";
import { curlExample, blockReason, isActive, jobUsage, mayNotFit, minutesLeft, modelKind, openAiUrls, promptSeconds, VIDEO_MODEL, type LlmJob } from "./llm";

const job: LlmJob = {
  id: "abc",
  state: "ready",
  url: "https://abc--8000.hf.jobs",
  flavor: "l40sx1",
  createdAt: "2026-12-26T11:00:00Z",
  startedAt: "2026-12-26T11:00:00Z",
  timeLimitMinutes: 60,
  message: null,
  contextLength: null,
};

describe("LLM deployment helpers", () => {
  it("treats only unfinished jobs as active", () => {
    expect(isActive(job)).toBe(true);
    expect(isActive({ ...job, state: "stopped" })).toBe(false);
    expect(isActive(null)).toBe(false);
  });

  it("counts down to the time limit", () => {
    expect(minutesLeft(job, Date.parse("2026-12-26T11:45:00Z"))).toBe(15);
    expect(minutesLeft({ ...job, startedAt: null }, 0)).toBeNull();
  });

  it("knows how each model is served", () => {
    expect(modelKind("m", null)).toBe("chat");
    expect(modelKind("m", "any-to-any")).toBe("omni");
    expect(modelKind(VIDEO_MODEL, "text-to-video")).toBe("video");
    expect(modelKind("m", "text-to-video")).toBeNull();
  });

  it("says why renting can't start", () => {
    expect(blockReason("m", "text-generation", true, "t4-small")).toBeNull();
    expect(blockReason("m", "text-to-image", true, null)).toContain("text-to-image");
    expect(blockReason(VIDEO_MODEL, "text-to-video", true, "l40sx1")).toBeNull();
    expect(blockReason(VIDEO_MODEL, "text-to-video", true, "t4-small")).toContain("l40sx1");
    expect(blockReason(VIDEO_MODEL, "text-to-video", false, null)).toContain("Hugging Face");
  });

  it("reads a video length from the prompt", () => {
    expect(promptSeconds("A 5 second clip of a kite")).toBe(5);
    expect(promptSeconds("a kite, 3-sec shot")).toBe(3);
    expect(promptSeconds("30 seconds of waves")).toBe(5);
    expect(promptSeconds("a 1950s car at dusk")).toBeNull();
  });

  it("counts time and cost from when the job starts", () => {
    const now = Date.parse("2026-12-26T11:40:00Z");
    expect(jobUsage(job, 1.5, now)).toEqual({ ms: 40 * 60_000, costUsd: 1 });
    expect(jobUsage({ ...job, startedAt: null }, 1.5, now).costUsd).toBe(0);
    expect(jobUsage(job, null, now).costUsd).toBeNull();
  });

  it("warns when a model is too big for one GPU", () => {
    expect(mayNotFit(15e9, 24)).toBe(false);
    expect(mayNotFit(30e9, 24)).toBe(true);
    expect(mayNotFit(null, 16)).toBe(false);
  });

  it("builds the OpenAI addresses and asks for a token only when needed", () => {
    expect(openAiUrls("http://localhost:8000").base).toBe("http://localhost:8000/v1");
    expect(curlExample("https://x.hf.jobs", "org/m", true)).toContain("Bearer $HF_TOKEN");
    expect(curlExample("http://localhost:8000", "org/m", false)).not.toContain("Bearer");
  });
});
