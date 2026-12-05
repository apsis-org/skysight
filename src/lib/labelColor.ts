/** Relative luminance of a 6-digit hex color (no `#`, GitHub's label format). */
function relativeLuminance(hex: string): number | null {
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Returns a readable text color (white or black) for a label background.
 * Picks whichever of white and black has the higher contrast ratio against the background. Black if the color is malformed.
 */
export function labelTextColor(hex: string): "#000000" | "#ffffff" {
  const l = relativeLuminance(hex);
  if (l === null) return "#000000";
  const contrastWithBlack = (l + 0.05) / 0.05;
  const contrastWithWhite = 1.05 / (l + 0.05);
  return contrastWithBlack >= contrastWithWhite ? "#000000" : "#ffffff";
}

/** Label background color. Gray if the color is malformed. */
export function labelBackground(hex: string): string {
  return relativeLuminance(hex) === null ? "#cccccc" : `#${hex}`;
}

type Rgb = readonly [number, number, number];

function parseHex(hex: string): Rgb | null {
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return null;
  const channel = (i: number) => Number.parseInt(hex.slice(i, i + 2), 16);
  return [channel(0), channel(2), channel(4)];
}

function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
}

/** Mixes `a` at `ratio` (0–1) with `b` for the rest (same as CSS `color-mix(in srgb, a ratio, b)`). */
function mix(a: Rgb, b: Rgb, ratio: number): Rgb {
  const channel = (i: 0 | 1 | 2) => a[i] * ratio + b[i] * (1 - ratio);
  return [channel(0), channel(1), channel(2)];
}

/** Contrast ratio of two colors (WCAG). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a.replace(/^#/, "")) ?? 0;
  const lb = relativeLuminance(b.replace(/^#/, "")) ?? 0;
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Contrast ratio required between label text and fill for body text. */
export const LABEL_MIN_CONTRAST = 4.5;

/**
 * The list surface color (--row-solid: App.css's translucent surface composited over its backdrop). Label fills are an opaque
 * color made by laying a faint tint over this.
 */
const SURFACE: Rgb = [0x0e, 0x0f, 0x19];

/**
 * Mix settings. fill and ink are the share of the label color mixed into the fill and text (the rest is white); line is the inner border opacity.
 * saturation scales the label color's saturation before mixing. Vivid colors stand out on the dark surface,
 * so saturation drops to 55% and the border is lighter too.
 */
const MIX = { fill: 0.14, ink: 0.6, line: 30, saturation: 0.55 } as const;
const WHITE: Rgb = [255, 255, 255];

/** Scales saturation by `factor` while keeping hue and lightness (HSL). */
function desaturate([r, g, b]: Rgb, factor: number): Rgb {
  if (factor === 1) return [r, g, b];
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const lightness = (max + min) / 2;
  // Lowering saturation is the same as pulling each channel toward the gray at that lightness.
  const gray = lightness * 255;
  return [gray + (r - gray) * factor, gray + (g - gray) * factor, gray + (b - gray) * factor];
}

/** Colors for a label's fill, text, and inner border. */
export type LabelTone = { fill: string; ink: string; line: string };

function tone(original: Rgb): LabelTone {
  const { fill: fillRatio, ink: inkRatio, line, saturation } = MIX;
  const color = desaturate(original, saturation);
  const fill = toHex(mix(color, SURFACE, fillRatio));
  // Keep the hue and push the text toward white until it has enough contrast against the fill.
  let ratio: number = inkRatio;
  let ink = toHex(mix(color, WHITE, ratio));
  while (ratio > 0 && contrastRatio(ink, fill) < LABEL_MIN_CONTRAST) {
    ratio = Math.max(0, ratio - 0.05);
    ink = toHex(mix(color, WHITE, ratio));
  }
  const [r, g, b] = color.map((channel) => Math.round(channel));
  return { fill, ink, line: `rgb(${r} ${g} ${b} / ${line}%)` };
}

/**
 * How a label looks. Keeps the hue of the GitHub color and tones the fill down by laying it faintly over the list surface
 * (so solid colors don't compete with the title). Text has at least 4.5:1 contrast against the fill.
 * Malformed colors are treated as gray.
 */
export function labelTone(hex: string): LabelTone {
  return tone(parseHex(hex) ?? [0xcc, 0xcc, 0xcc]);
}
