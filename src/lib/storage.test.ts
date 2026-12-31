import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readOwnerStorage, writeOwnerStorage } from "./storage";

/** Like the WebView's localStorage: saved keys are the object's own keys. */
const storagePrototype = {
  getItem(this: Record<string, string>, key: string) {
    return Object.keys(this).includes(key) ? this[key] : null;
  },
  setItem(this: Record<string, string>, key: string, value: string) {
    this[key] = value;
  },
};

let saved: Record<string, string>;

beforeEach(() => {
  saved = Object.create(storagePrototype) as Record<string, string>;
  vi.stubGlobal("window", { localStorage: saved });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readOwnerStorage", () => {
  it("reads what was saved with another case of the owner", () => {
    writeOwnerStorage("skysight.sort", "Octo-Org", 1);
    expect(Object.keys(saved)).toEqual(["skysight.sort:octo-org"]);
    expect(readOwnerStorage("skysight.sort", "octo-ORG")).toBe("1");
  });

  it("finds a value saved before keys were lowercase, until a new one is saved", () => {
    saved["skysight.repoFilter:Octo-Org"] = "1";
    expect(readOwnerStorage("skysight.repoFilter", "octo-org")).toBe("1");
    expect(readOwnerStorage("skysight.repoFilter", "OCTO-ORG")).toBe("1");
    writeOwnerStorage("skysight.repoFilter", "octo-org", 2);
    expect(readOwnerStorage("skysight.repoFilter", "Octo-Org")).toBe("2");
  });

  it("doesn't read another owner's or setting's value", () => {
    saved["skysight.sort:Octo"] = "1";
    saved["skysight.sort"] = "2";
    expect(readOwnerStorage("skysight.sort", "octo-org")).toBeNull();
    expect(readOwnerStorage("skysight.repoFilter", "octo")).toBeNull();
  });

  it("returns null when storage is unavailable", () => {
    vi.stubGlobal("window", {});
    expect(readOwnerStorage("skysight.sort", "octo")).toBeNull();
  });
});
