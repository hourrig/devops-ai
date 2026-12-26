import { describe, expect, it } from "vitest";
import {
  curlExample,
  formatLimit,
  formatRemaining,
  gpuHourlyUsd,
  isExpiringSoon,
  isValidHfToken,
  isValidModel,
  isValidVolume,
  maxCostUsd,
} from "./gpu";
import type { InstanceTypeOption } from "../types/rental";

const g5: InstanceTypeOption = {
  instanceType: "g5.xlarge",
  vcpus: 4,
  memoryGib: 16,
  hourlyUsd: 1.0,
  priceSource: "aws-pricing",
  gpu: { name: "A10G", vramGib: 24, defaultVolumeGb: 200 },
  ebsUsdPerGbHour: 0.0001,
};

describe("isValidModel", () => {
  it("accepts hub model ids", () => {
    for (const ok of ["Qwen/Qwen2.5-1.5B-Instruct", "gpt2", "mistralai/Mistral-7B-v0.3"]) {
      expect(isValidModel(ok)).toBe(true);
    }
  });

  it("rejects ids that could break out of a unit file", () => {
    for (const bad of ["", "a b", "x; rm -rf /", "a/b/c", "../x", "-f", "/abs", "m\nExecStart=x"]) {
      expect(isValidModel(bad)).toBe(false);
    }
  });
});

describe("token and disk validation", () => {
  it("checks the token shape", () => {
    expect(isValidHfToken("hf_AbCdEfGhIjKl")).toBe(true);
    expect(isValidHfToken("short")).toBe(false);
    expect(isValidHfToken("hf_has space")).toBe(false);
  });

  it("keeps the disk size in range", () => {
    expect(isValidVolume(200)).toBe(true);
    expect(isValidVolume(100)).toBe(false);
    expect(isValidVolume(2000)).toBe(false);
    expect(isValidVolume(200.5)).toBe(false);
  });
});

describe("pricing", () => {
  it("adjusts the listed price for the chosen disk", () => {
    expect(gpuHourlyUsd(g5, 200)).toBeCloseTo(1.0);
    expect(gpuHourlyUsd(g5, 400)).toBeCloseTo(1.02);
  });

  it("has no price when the listing has none or the machine is not a GPU", () => {
    expect(gpuHourlyUsd({ ...g5, hourlyUsd: null }, 200)).toBeNull();
    expect(gpuHourlyUsd({ ...g5, gpu: null }, 200)).toBeNull();
  });

  it("bounds the cost at the time limit", () => {
    expect(maxCostUsd(1.2, 120)).toBeCloseTo(2.4);
  });
});

describe("time formatting", () => {
  it("formats limits", () => {
    expect(formatLimit(30)).toBe("30 min");
    expect(formatLimit(120)).toBe("2 h");
    expect(formatLimit(150)).toBe("2 h 30 min");
  });

  it("formats the countdown", () => {
    const now = 1_000_000;
    expect(formatRemaining(now + (2 * 3600 + 5 * 60) * 1000, now)).toBe("2 h 05 min left");
    expect(formatRemaining(now + 90 * 1000, now)).toBe("1 min left");
    expect(formatRemaining(now + 20 * 1000, now)).toBe("20 s left");
    expect(formatRemaining(now - 5, now)).toBe("Time is up");
  });

  it("warns in the last ten minutes", () => {
    const now = 1_000_000;
    expect(isExpiringSoon(now + 5 * 60 * 1000, now)).toBe(true);
    expect(isExpiringSoon(now + 30 * 60 * 1000, now)).toBe(false);
  });
});

describe("curlExample", () => {
  it("points at the models endpoint", () => {
    expect(curlExample("http://localhost:8000")).toBe("curl http://localhost:8000/v1/models");
  });
});
