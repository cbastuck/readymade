/**
 * Picture → closed paths, the other half of the Text Path service. A picture
 * is shrunk, turned into tones, cut at a threshold into ink and paper, and the
 * ink's outlines are traced with the same marching squares that trace a
 * font's letters (`traceOutlines`). The longest outlines are kept, ordered so
 * the pen travels as little as it can between them, and joined into one loop
 * with pen-up bridges — one piece, written in one lap.
 *
 * The frame: the picture's longest side is PICTURE_UNITS wide, origin at its
 * top-left, y growing downwards as on a canvas.
 *
 * What it is good at is what has a clear edge between ink and paper: a logo, a
 * silhouette, a drawing on paper, a high-contrast photo. A picture with a
 * transparent background is traced by its shape — what is opaque is ink.
 */

import { Bounds, PathSet, Point, boundsOf, decimate } from "./fourier";
import { REFERENCE_MAX_POINTS, SampleBudget, UnitLoop, joinLoops, traceOutlines } from "./textPath";
import type { PictureInk } from "../text-path-modes";

// Longest side, in pixels, a picture is traced at. Enough for a logo's
// details, small enough that tracing it again as a knob turns stays quick.
export const PICTURE_SIZE = 320;
const PICTURE_UNITS = 10;
const PICTURE_BUDGET: SampleBudget = { min: 600, max: 1600, perLoop: 60 };
// Share of pixels that has to be see-through before a picture counts as one
// with a transparent background.
const TRANSPARENT_SHARE = 0.02;

/** A picture as tones, 0 black to 255 white, at the size it is traced at. */
export type Picture = {
  tone: Uint8Array;
  width: number;
  height: number;
  label: string;
};

export type TraceOptions = {
  // Percent of white the cut between ink and paper sits at; 0 finds it from
  // the picture (Otsu's method).
  threshold: number;
  ink: PictureInk;
  // How many outlines to keep, longest first.
  detail: number;
};

type Source = Blob | ImageBitmap | ImageData | HTMLImageElement | HTMLCanvasElement | HTMLVideoElement;

function isSource(value: unknown): value is Source {
  return (
    (typeof Blob !== "undefined" && value instanceof Blob) ||
    (typeof ImageBitmap !== "undefined" && value instanceof ImageBitmap) ||
    (typeof ImageData !== "undefined" && value instanceof ImageData) ||
    (typeof HTMLImageElement !== "undefined" && value instanceof HTMLImageElement) ||
    (typeof HTMLCanvasElement !== "undefined" && value instanceof HTMLCanvasElement) ||
    (typeof HTMLVideoElement !== "undefined" && value instanceof HTMLVideoElement)
  );
}

function labelOf(source: Source): string {
  const name = typeof File !== "undefined" && source instanceof File ? source.name : "";
  return name.replace(/\.[^.]+$/, "") || "picture";
}

/**
 * The picture in an input, and what to call it: the input itself, or its
 * `image` (what Camera sends) or `file` (what Image Picker sends). A Blob that
 * is not an image is not one.
 */
export function pictureOf(input: unknown): { source: Source; label: string } | null {
  const candidate = isSource(input)
    ? input
    : input && typeof input === "object"
      ? ((input as { image?: unknown }).image ?? (input as { file?: unknown }).file)
      : undefined;
  if (!isSource(candidate)) {
    return null;
  }
  if (candidate instanceof Blob && candidate.type && !candidate.type.startsWith("image/")) {
    return null;
  }
  return { source: candidate, label: labelOf(candidate) };
}

/**
 * RGBA pixels as tones. Opaque pictures by their luminance; a picture with a
 * transparent background by its alpha, so a white logo on nothing is as much
 * a shape as a black one.
 */
export function toneOf(rgba: ArrayLike<number>, width: number, height: number): Uint8Array {
  const n = width * height;
  let seeThrough = 0;
  for (let i = 0; i < n; i++) {
    if (rgba[i * 4 + 3] < 128) {
      seeThrough++;
    }
  }
  const byAlpha = seeThrough > n * TRANSPARENT_SHARE;
  const tone = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const a = rgba[i * 4 + 3];
    if (byAlpha) {
      tone[i] = 255 - a;
    } else {
      const lum = 0.2126 * rgba[i * 4] + 0.7152 * rgba[i * 4 + 1] + 0.0722 * rgba[i * 4 + 2];
      tone[i] = Math.round(lum);
    }
  }
  return blur(tone, width, height);
}

/** A 3×3 box blur, so single noisy pixels do not become outlines of their own. */
function blur(tone: Uint8Array, width: number, height: number): Uint8Array {
  const out = new Uint8Array(tone.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let count = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          sum += tone[yy * width + xx];
          count++;
        }
      }
      out[y * width + x] = Math.round(sum / count);
    }
  }
  return out;
}

/** The tone that best splits a picture into two groups (Otsu's method). */
export function otsu(tone: Uint8Array): number {
  const hist = new Array<number>(256).fill(0);
  for (const t of tone) {
    hist[t]++;
  }
  const total = tone.length;
  let sumAll = 0;
  for (let t = 0; t < 256; t++) {
    sumAll += t * hist[t];
  }
  let sumBelow = 0;
  let below = 0;
  let best = 127;
  let bestVar = -1;
  for (let t = 0; t < 256; t++) {
    below += hist[t];
    if (below === 0) continue;
    const above = total - below;
    if (above === 0) break;
    sumBelow += t * hist[t];
    const meanBelow = sumBelow / below;
    const meanAbove = (sumAll - sumBelow) / above;
    const between = below * above * (meanBelow - meanAbove) ** 2;
    if (between > bestVar) {
      bestVar = between;
      best = t;
    }
  }
  return best;
}

/** Ink (1) and paper (0): tones at or below the cut are dark. */
export function maskOf(picture: Picture, options: Pick<TraceOptions, "threshold" | "ink">): Uint8Array {
  const { tone, width, height } = picture;
  const cut =
    options.threshold > 0
      ? Math.round((Math.min(100, options.threshold) / 100) * 255)
      : otsu(tone);
  let inkIsDark = options.ink !== "light";
  if (options.ink === "auto") {
    // Paper is what the border is mostly made of.
    let border = 0;
    let light = 0;
    for (let x = 0; x < width; x++) {
      for (const y of [0, height - 1]) {
        border++;
        if (tone[y * width + x] > cut) light++;
      }
    }
    for (let y = 1; y < height - 1; y++) {
      for (const x of [0, width - 1]) {
        border++;
        if (tone[y * width + x] > cut) light++;
      }
    }
    inkIsDark = light * 2 >= border;
  }
  const mask = new Uint8Array(tone.length);
  for (let i = 0; i < tone.length; i++) {
    mask[i] = tone[i] <= cut === inkIsDark ? 1 : 0;
  }
  return mask;
}

/**
 * Orders outlines so each starts as near as it can to where the one before
 * it ends — the longest first — and rotates each to start there. Shortens
 * the pen-up bridges, which the circles have to draw too.
 */
export function nearestOrder(loops: UnitLoop[]): UnitLoop[] {
  if (loops.length === 0) {
    return [];
  }
  const left = loops.slice();
  const first = left.reduce((a, b) => (b.perim > a.perim ? b : a));
  left.splice(left.indexOf(first), 1);
  const ordered: UnitLoop[] = [first];
  while (left.length > 0) {
    const anchor = ordered[ordered.length - 1].pts[0];
    let bestLoop = 0;
    let bestVertex = 0;
    let bestD = Infinity;
    left.forEach((loop, li) => {
      loop.pts.forEach((p, pi) => {
        const d = (p[0] - anchor[0]) ** 2 + (p[1] - anchor[1]) ** 2;
        if (d < bestD) {
          bestD = d;
          bestLoop = li;
          bestVertex = pi;
        }
      });
    });
    const [loop] = left.splice(bestLoop, 1);
    ordered.push({
      perim: loop.perim,
      pts: loop.pts.slice(bestVertex).concat(loop.pts.slice(0, bestVertex)),
    });
  }
  return ordered;
}

/** A picture's outlines as one piece; null when nothing in it can be traced. */
export function tracePicture(picture: Picture, options: TraceOptions): PathSet | null {
  const mask = maskOf(picture, options);
  const traced = traceOutlines(mask, picture.width, picture.height);
  if (traced.length === 0) {
    return null;
  }
  const scale = PICTURE_UNITS / Math.max(picture.width, picture.height);
  const kept = traced
    .slice()
    .sort((a, b) => b.perim - a.perim)
    .slice(0, Math.max(1, Math.round(options.detail)))
    .map((l) => ({
      perim: l.perim,
      pts: l.pts.map((p): Point => [p.x * scale, p.y * scale]),
    }));
  const loops = nearestOrder(kept);
  const { points, penDown } = joinLoops(loops, PICTURE_BUDGET);
  const maxCircles = points.length - 1;
  const reference = loops.map((l) => ({
    points: decimate(l.pts, REFERENCE_MAX_POINTS),
    closed: true,
  }));
  const bounds: Bounds = boundsOf([points, ...reference.map((r) => r.points)])!;
  return {
    bounds,
    pieces: [
      {
        label: picture.label,
        points,
        penDown,
        reference,
        circles: Math.min(Math.max(160, Math.round(maxCircles * 0.4)), maxCircles),
      },
    ],
  };
}

/** Decodes and shrinks a picture to PICTURE_SIZE, as tones. Needs a 2-D canvas. */
export async function decodePicture(source: Source, label: string): Promise<Picture | null> {
  if (typeof document === "undefined") {
    return null;
  }
  const bitmap = await createImageBitmap(source);
  try {
    const scale = Math.min(1, PICTURE_SIZE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      return null;
    }
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height);
    return { tone: toneOf(data, width, height), width, height, label };
  } finally {
    bitmap.close();
  }
}
