import type { CSSProperties } from "react";

import type { FacadeAccent, FacadeTheme } from "./types";

/**
 * A facade's own look (`FacadeDescriptor.theme`), turned into what its root
 * element carries — shared by the desktop renderer and the mobile view, so a
 * board looks the same in both.
 *
 * Everything is a CSS custom property set on the facade's root, so it reaches
 * every widget below without any of them knowing there is a theme: the widgets
 * already draw in `--hkp-accent` and `--primary`, and the ones that need a
 * font of their own ask for `--hkp-facade-font` before their fallback.
 *
 * Anything a board writes that is not one of the names here is ignored rather
 * than passed on: a theme is a choice among looks the host knows how to draw,
 * never CSS a board puts on somebody else's screen.
 */

type AccentColours = {
  // HSL channels, the form `--primary` is kept in.
  light: string;
  dark: string;
  // What is written on the accent: a button's label.
  on: string;
};

const WHITE = "0 0% 100%";
const INK = "24 10% 10%";

// Each accent is a mid tone on a light screen and a lighter one on a dark
// screen, so a link drawn in it reads on either.
export const FACADE_ACCENTS: Record<FacadeAccent, AccentColours> = {
  blue: { light: "211 75% 45%", dark: "211 85% 62%", on: WHITE },
  teal: { light: "184 85% 30%", dark: "180 60% 50%", on: WHITE },
  green: { light: "152 65% 32%", dark: "150 50% 50%", on: WHITE },
  amber: { light: "36 95% 48%", dark: "38 95% 58%", on: INK },
  red: { light: "4 72% 48%", dark: "4 85% 64%", on: WHITE },
  rose: { light: "343 72% 48%", dark: "343 85% 66%", on: WHITE },
  violet: { light: "262 55% 52%", dark: "262 75% 70%", on: WHITE },
};

export const FACADE_FONTS: Record<NonNullable<FacadeTheme["font"]>, string> = {
  sans: "'DM Sans', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  serif: "ui-serif, Charter, 'Iowan Old Style', Georgia, Cambria, 'Times New Roman', serif",
  mono: "'Recursive', monospace",
};

/** The font a facade without a theme is drawn in. */
export const DEFAULT_FACADE_FONT = FACADE_FONTS.mono;

// Narrower than a phone is not a column, it is a mistake.
const MIN_COLUMN = 320;

/**
 * What the facade's root carries: the accent, as properties the stylesheet
 * picks between for light and dark (`[data-facade-accent]` in index.css), and
 * the font.
 */
export function facadeRootProps(theme: FacadeTheme | undefined): {
  style: CSSProperties;
  "data-facade-accent"?: string;
} {
  const accent =
    theme?.accent && Object.prototype.hasOwnProperty.call(FACADE_ACCENTS, theme.accent)
      ? FACADE_ACCENTS[theme.accent]
      : null;
  const font =
    theme?.font && Object.prototype.hasOwnProperty.call(FACADE_FONTS, theme.font)
      ? FACADE_FONTS[theme.font]
      : null;
  const style: Record<string, string> = {
    fontFamily: font ?? DEFAULT_FACADE_FONT,
  };
  if (font) {
    style["--hkp-facade-font"] = font;
  }
  if (!accent) {
    return { style: style as CSSProperties };
  }
  style["--facade-accent-light"] = accent.light;
  style["--facade-accent-dark"] = accent.dark;
  style["--facade-accent-on"] = accent.on;
  return {
    style: style as CSSProperties,
    "data-facade-accent": theme!.accent,
  };
}

/** The widest the facade's column gets, or null for the whole window. */
export function facadeMaxWidth(theme: FacadeTheme | undefined): number | null {
  const width = theme?.maxWidth;
  if (typeof width !== "number" || !Number.isFinite(width)) {
    return null;
  }
  return Math.max(MIN_COLUMN, Math.round(width));
}

/**
 * The column a facade's content is drawn in: centred, and no wider than the
 * theme allows. Nothing for a facade that fills the window.
 */
export function facadeColumnStyle(
  theme: FacadeTheme | undefined,
): CSSProperties {
  const maxWidth = facadeMaxWidth(theme);
  if (maxWidth === null) {
    return {};
  }
  return { width: "100%", maxWidth, marginInline: "auto" };
}
