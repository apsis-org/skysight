import { describe, expect, it } from "vitest";
import {
  LABEL_MIN_CONTRAST,
  contrastRatio,
  labelBackground,
  labelTextColor,
  labelTone,
} from "./labelColor";

describe("labelTextColor", () => {
  it("white on dark backgrounds", () => {
    expect(labelTextColor("000000")).toBe("#ffffff");
    expect(labelTextColor("0052cc")).toBe("#ffffff");
  });

  it("black on light backgrounds", () => {
    expect(labelTextColor("ffffff")).toBe("#000000");
    expect(labelTextColor("fbca04")).toBe("#000000");
  });

  it("picks the higher-contrast option for midtones", () => {
    // The red of GitHub's bug label. Contrast with black (about 5.3) beats white (about 4.0).
    expect(labelTextColor("d73a4a")).toBe("#000000");
    // Grays at the boundary (relative luminance about 0.18). #757575 favors white, #777777 favors black.
    expect(labelTextColor("757575")).toBe("#ffffff");
    expect(labelTextColor("777777")).toBe("#000000");
  });

  it("handles uppercase hex", () => {
    expect(labelTextColor("FFFFFF")).toBe("#000000");
  });

  it("black for malformed input", () => {
    expect(labelTextColor("#ffffff")).toBe("#000000");
    expect(labelTextColor("fff")).toBe("#000000");
    expect(labelTextColor("zzzzzz")).toBe("#000000");
  });
});

describe("labelBackground", () => {
  it("returns the color with #", () => {
    expect(labelBackground("d73a4a")).toBe("#d73a4a");
  });

  it("gray for malformed input", () => {
    expect(labelBackground("red")).toBe("#cccccc");
  });
});

describe("labelTone", () => {
  // Sample data and GitHub's default label colors, including yellows (on-hold, performance, enhancement).
  const colors = [
    "e4e669",
    "fbca04",
    "a2eeef",
    "c5def5",
    "d73a4a",
    "b60205",
    "7057ff",
    "5319e7",
    "0075ca",
    "0e8a16",
    "ffffff",
    "000000",
  ];

  it("text has at least 4.5:1 contrast against the fill", () => {
    for (const color of colors) {
      const tone = labelTone(color);
      expect(contrastRatio(tone.ink, tone.fill)).toBeGreaterThanOrEqual(LABEL_MIN_CONTRAST);
    }
  });

  it("the fill is a faint tint over the list surface (not the solid color)", () => {
    expect(contrastRatio(labelTone("fbca04").fill, "#10111b")).toBeLessThan(2);
  });

  it("treats malformed input as gray", () => {
    expect(labelTone("red")).toEqual(labelTone("cccccc"));
  });

  it("drops saturation to 55% and the inner border to 30% opacity", () => {
    // HSL saturation.
    const saturation = (r: number, g: number, b: number) => {
      const max = Math.max(r, g, b) / 255;
      const min = Math.min(r, g, b) / 255;
      const l = (max + min) / 2;
      return max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
    };
    const parseLine = (line: string) => {
      const match = /^rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)$/.exec(line);
      if (!match) throw new Error(`unexpected line: ${line}`);
      return match.slice(1).map(Number);
    };
    const [r, g, b, alpha] = parseLine(labelTone("0e8a16").line);
    expect(alpha).toBe(30);
    expect(saturation(r, g, b)).toBeCloseTo(saturation(0x0e, 0x8a, 0x16) * 0.55, 1);
  });
});
