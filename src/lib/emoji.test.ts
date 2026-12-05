import { describe, expect, it } from "vitest";
import { emojify } from "./emoji";

describe("emojify", () => {
  it("replaces shortcodes with emoji", () => {
    expect(emojify("PR: Bug Fix :bug:")).toBe("PR: Bug Fix 🐛");
  });

  it("replaces names with symbols and multiple shortcodes", () => {
    expect(emojify(":+1: :-1::rocket:")).toBe("👍 👎🚀");
  });

  it("leaves unknown names as is", () => {
    expect(emojify(":octocat: :no_such_emoji:")).toBe(":octocat: :no_such_emoji:");
  });

  it("does not treat Object property names as emoji", () => {
    expect(emojify(":constructor: :toString:")).toBe(":constructor: :toString:");
  });

  it("leaves strings without shortcodes unchanged", () => {
    expect(emojify("priority: high")).toBe("priority: high");
  });
});
