import { describe, expect, it } from "vitest";
import { EMPTY_DRAFT } from "../state/rentalReducer";
import { loadProjectSetups, PROJECT_SETUPS_KEY, saveProjectSetups } from "./projectSetups";

function memoryStore() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

describe("saved project setups", () => {
  it("keeps each project's choices but never its password or token", () => {
    const store = memoryStore();
    saveProjectSetups(store, {
      "local/a": {
        ...EMPTY_DRAFT,
        vmUsername: "dev",
        vmPassword: "secret-password",
        selectedMachineProfileId: "m8i.large",
        gpuSettings: { ...EMPTY_DRAFT.gpuSettings, hfToken: "hf_secrettoken" },
      },
    });
    const raw = store.getItem(PROJECT_SETUPS_KEY)!;
    expect(raw).not.toContain("secret");
    const loaded = loadProjectSetups(store, EMPTY_DRAFT)["local/a"];
    expect(loaded.vmUsername).toBe("dev");
    expect(loaded.selectedMachineProfileId).toBe("m8i.large");
  });

  it("ignores unreadable data", () => {
    const store = memoryStore();
    store.setItem(PROJECT_SETUPS_KEY, "not json");
    expect(loadProjectSetups(store, EMPTY_DRAFT)).toEqual({});
  });
});
