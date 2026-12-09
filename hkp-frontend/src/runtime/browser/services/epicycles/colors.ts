/**
 * The colours an Epicycles drawing is made of, derived from the two a person
 * picks: the background and the ink. The defaults give back the prototype's
 * colours exactly; any other choice is tinted from the same recipe, and a
 * light background switches the grid, the faint original and the text to dark
 * tones so they stay visible.
 */

export const DEFAULT_BACKGROUND = "#07090f";
export const DEFAULT_INK = "#f6b94c";

type RGB = [number, number, number];

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** "#rgb" or "#rrggbb", lower-cased to "#rrggbb"; null for anything else. */
export function normalizeHex(value: unknown): string | null {
  if (typeof value !== "string" || !HEX.test(value.trim())) {
    return null;
  }
  const hex = value.trim().slice(1).toLowerCase();
  const full = hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex;
  return `#${full}`;
}

function rgbOf(hex: string): RGB {
  const h = normalizeHex(hex) ?? DEFAULT_BACKGROUND;
  return [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
}

function mix(a: RGB, b: RGB, t: number): RGB {
  return [0, 1, 2].map((i) => Math.round(a[i] + (b[i] - a[i]) * t)) as RGB;
}

const rgba = ([r, g, b]: RGB, alpha: number) => `rgba(${r}, ${g}, ${b}, ${alpha})`;
const rgb = ([r, g, b]: RGB) => `rgb(${r}, ${g}, ${b})`;

/** Relative luminance, 0 (black) … 1 (white). */
export function luminance(hex: string): number {
  const [r, g, b] = rgbOf(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export type Scheme = {
  // Background gradient, centre to edge.
  centre: string;
  edge: string;
  grid: string;
  axes: string;
  original: string;
  text: string;
  hint: string;
  pin: string;
  anchor: string;
  // Circles turning counter-clockwise and clockwise, ring and arm, as
  // "r, g, b" for an opacity to be added.
  ccwRing: string;
  ccwArm: string;
  cwRing: string;
  cwArm: string;
};

const DARK_CIRCLES = {
  ccwRing: "94, 208, 255",
  ccwArm: "148, 226, 255",
  cwRing: "167, 139, 250",
  cwArm: "196, 176, 255",
};

// Deeper tones of the same cyan and violet, for paper rather than night.
const LIGHT_CIRCLES = {
  ccwRing: "8, 145, 178",
  ccwArm: "14, 116, 144",
  cwRing: "124, 58, 237",
  cwArm: "109, 40, 217",
};

export type Ink = {
  // The ink at an opacity, for glows and faint previews.
  at: (alpha: number) => string;
  // Brighter tones: the trace being written, the ribbon after it, the pen tip.
  trace: string;
  ribbon: string;
  ribbonGlow: string;
  tipGlow: string;
  tip: string;
};

const WHITE: RGB = [255, 255, 255];

export function schemeFor(background: string): Scheme {
  const bg = rgbOf(background);
  if (normalizeHex(background) === DEFAULT_BACKGROUND) {
    return {
      centre: "#11182b",
      edge: DEFAULT_BACKGROUND,
      grid: "rgba(148, 175, 225, 0.11)",
      axes: "rgba(148, 175, 225, 0.06)",
      original: "rgba(176, 198, 238, 0.24)",
      text: "#93a4c3",
      hint: "#627392",
      pin: "rgba(226, 238, 255, 0.55)",
      anchor: "rgba(148, 175, 225, 0.45)",
      ...DARK_CIRCLES,
    };
  }
  if (luminance(background) > 0.45) {
    return {
      centre: rgb(mix(bg, WHITE, 0.35)),
      edge: rgb(bg),
      grid: "rgba(40, 56, 90, 0.16)",
      axes: "rgba(40, 56, 90, 0.08)",
      original: "rgba(40, 56, 90, 0.32)",
      text: "#4a5873",
      hint: "#6b7891",
      pin: "rgba(30, 41, 59, 0.55)",
      anchor: "rgba(40, 56, 90, 0.5)",
      ...LIGHT_CIRCLES,
    };
  }
  return {
    centre: rgb(mix(bg, WHITE, 0.06)),
    edge: rgb(bg),
    grid: "rgba(148, 175, 225, 0.11)",
    axes: "rgba(148, 175, 225, 0.06)",
    original: "rgba(176, 198, 238, 0.24)",
    text: "#93a4c3",
    hint: "#627392",
    pin: "rgba(226, 238, 255, 0.55)",
    anchor: "rgba(148, 175, 225, 0.45)",
    ...DARK_CIRCLES,
  };
}

export function inkFor(ink: string): Ink {
  const base = rgbOf(normalizeHex(ink) ?? DEFAULT_INK);
  if (normalizeHex(ink) === DEFAULT_INK) {
    return {
      at: (alpha) => rgba(base, alpha),
      trace: "#ffd166",
      ribbon: "#ffe28a",
      ribbonGlow: "rgba(255, 209, 102, 0.28)",
      tipGlow: "rgba(255, 240, 185, 0.95)",
      tip: "#fff9e6",
    };
  }
  const light = mix(base, WHITE, 0.25);
  return {
    at: (alpha) => rgba(base, alpha),
    trace: rgb(light),
    ribbon: rgb(mix(base, WHITE, 0.45)),
    ribbonGlow: rgba(light, 0.28),
    tipGlow: rgba(mix(base, WHITE, 0.65), 0.95),
    tip: rgb(mix(base, WHITE, 0.9)),
  };
}
