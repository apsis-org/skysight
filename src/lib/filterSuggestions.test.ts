import { describe, expect, it } from "vitest";
import { NO_PROJECT } from "./columnFilter";
import { suggestValues } from "./filterSuggestions";

const values = (choices: string[], chosen: string[], query: string) =>
  suggestValues(choices, chosen, query).options.map((o) => (o.typed ? `+${o.value}` : o.value));

describe("suggestValues", () => {
  it("offers every value not chosen yet while nothing is typed", () => {
    expect(values(["bug", "ui"], ["BUG"], "")).toEqual(["ui"]);
    expect(suggestValues(["bug"], [], "").best).toBe(-1);
  });

  it("offers matching values, then the typed text", () => {
    expect(values(["Debug", "ui"], [], " bug ")).toEqual(["Debug", "+bug"]);
    expect(values(["ui"], [], "new")).toEqual(["+new"]);
  });

  it("puts an exact match first and doesn't offer the typed text again", () => {
    expect(values(["a bug", "Bug"], [], "bug")).toEqual(["Bug", "a bug"]);
    expect(suggestValues(["a bug", "Bug"], [], "bug")).toMatchObject({ best: 0, confirmed: "Bug" });
    expect(values(["ui"], ["bug"], "bug")).toEqual([]);
  });

  it("matches names as displayed", () => {
    expect(suggestValues([NO_PROJECT], [], "no project").confirmed).toBe(NO_PROJECT);
    expect(suggestValues(["bug"], [], " bu ").confirmed).toBe("bu");
  });
});
