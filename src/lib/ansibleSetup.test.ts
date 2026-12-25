import { describe, expect, it } from "vitest";
import { appendLog, needsSetup, type AnsibleStatus } from "./ansibleSetup";

const base: AnsibleStatus = {
  installed: false,
  version: null,
  path: null,
  installCommand: "brew install ansible",
  manualHint: "brew install ansible",
};

describe("needsSetup", () => {
  it("asks for setup only when Ansible is missing", () => {
    expect(needsSetup(base)).toBe(true);
    expect(needsSetup({ ...base, installed: true, version: "ansible-playbook [core 2.17.1]" })).toBe(false);
  });
});

describe("appendLog", () => {
  it("appends lines in order", () => {
    expect(appendLog(["a"], "b")).toEqual(["a", "b"]);
  });

  it("drops the oldest lines past the limit", () => {
    expect(appendLog(["a", "b"], "c", 2)).toEqual(["b", "c"]);
  });
});
