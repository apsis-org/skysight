import { describe, expect, it } from "vitest";
import { parseRepoPins, toggleRepoPin } from "./repoPins";

describe("parseRepoPins", () => {
  it("reads saved pins in order", () => {
    expect(parseRepoPins('["apsis-org/web","apsis-org/api"]')).toEqual([
      "apsis-org/web",
      "apsis-org/api",
    ]);
  });

  it("empty when nothing is saved", () => {
    expect(parseRepoPins(null)).toEqual([]);
  });

  it.each(["", "{", "null", "1", '"apsis-org/web"', "{}"])(
    "empty for the malformed value %j",
    (json) => {
      expect(parseRepoPins(json)).toEqual([]);
    },
  );

  it("drops entries that aren't strings", () => {
    expect(parseRepoPins('[1,"apsis-org/web",null]')).toEqual(["apsis-org/web"]);
  });
});

describe("toggleRepoPin", () => {
  it("adds a new pin after the existing ones", () => {
    expect(toggleRepoPin(["apsis-org/web"], "apsis-org/api")).toEqual([
      "apsis-org/web",
      "apsis-org/api",
    ]);
  });

  it("removes a pin regardless of case and keeps the others", () => {
    expect(toggleRepoPin(["apsis-org/web", "apsis-org/not-shown"], "Apsis-Org/WEB")).toEqual([
      "apsis-org/not-shown",
    ]);
  });

  it("does not change the original array", () => {
    const pins = ["apsis-org/web"];
    toggleRepoPin(pins, "apsis-org/web");
    toggleRepoPin(pins, "apsis-org/api");
    expect(pins).toEqual(["apsis-org/web"]);
  });
});
