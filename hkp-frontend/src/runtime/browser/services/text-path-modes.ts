// Shared by TextPath.ts and TextPathUI.tsx, kept apart so neither imports the
// other.
export const TEXT_PATH_MODES = ["handwriting", "outline"] as const;
export type TextPathMode = (typeof TEXT_PATH_MODES)[number];

export const OUTLINE_FONT_NAMES = ["serif", "sans", "script"] as const;
export type OutlineFont = (typeof OUTLINE_FONT_NAMES)[number];

// Which side of the threshold a picture's lines are drawn around: the dark
// parts, the light parts, or whichever the picture's border is not.
export const PICTURE_INKS = ["auto", "dark", "light"] as const;
export type PictureInk = (typeof PICTURE_INKS)[number];
