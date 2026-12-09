// Shared by Figure.ts, FigureUI.tsx and epicycles/figures.ts, kept apart so
// the panel does not import the service.
export const FIGURE_NAMES = ["stickman", "car", "oldman"] as const;
export type FigureName = (typeof FIGURE_NAMES)[number];

export const MIN_FRAMES = 2;
export const MAX_FRAMES = 64;

export const FIGURE_TITLES: Record<FigureName, string> = {
  stickman: "Stickman in the park",
  car: "Bouncy car",
  oldman: "Talking old man",
};
