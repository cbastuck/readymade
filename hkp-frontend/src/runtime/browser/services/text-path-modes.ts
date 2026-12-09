// Shared by TextPath.ts and TextPathUI.tsx, kept apart so neither imports the
// other.
export const TEXT_PATH_MODES = ["handwriting", "outline"] as const;
export type TextPathMode = (typeof TEXT_PATH_MODES)[number];

export const OUTLINE_FONT_NAMES = ["serif", "sans", "script"] as const;
export type OutlineFont = (typeof OUTLINE_FONT_NAMES)[number];
