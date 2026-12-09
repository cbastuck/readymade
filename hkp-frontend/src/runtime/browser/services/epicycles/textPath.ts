/**
 * Text → closed paths, the geometry behind the Text Path service. Two ways to
 * write a word, both from the Fourier epicycles prototype:
 *
 * - handwriting: chained cursive glyphs, one unbroken stroke per word, closed
 *   by an underline flourish that sweeps back to where the word began.
 * - outline: the word rendered in a font, its letter outlines traced with
 *   marching squares and joined by short pen-up bridges into one loop.
 *
 * Every piece is laid out in one frame: glyph units, baseline at y = 0, x-height
 * at y = -1, y growing downwards as on a canvas. A sentence is one piece per
 * word, each already in its place on the line, so a renderer that fits the
 * whole set draws every word where it belongs.
 */

import { CURSIVE_GLYPHS } from "./cursiveGlyphs";
import {
  Bounds,
  PathPiece,
  PathSet,
  Point,
  boundsOf,
  decimate,
  resampleClosed,
} from "./fourier";
import type { OutlineFont, TextPathMode } from "../text-path-modes";

const SLANT = 0.16;
// Glyph units per em for outline text, so both modes share a scale: a cursive
// capital reaches 1.72 units above the baseline, a font's cap height ~0.7 em.
const UNITS_PER_EM = 2.4;
export const REFERENCE_MAX_POINTS = 240;

export const OUTLINE_FONTS: Record<OutlineFont, string> = {
  serif: 'bold {size}px Georgia, "Times New Roman", serif',
  sans: '700 {size}px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif',
  script:
    'italic 700 {size}px "Snell Roundhand", "Apple Chancery", "Brush Script MT", Georgia, serif',
};

type Pt = { x: number; y: number };

function catmullRom(ctrl: Array<[number, number]>, stepsPerSeg: number): Array<[number, number]> {
  if (ctrl.length < 2) {
    return ctrl.slice();
  }
  const out: Array<[number, number]> = [ctrl[0]];
  const n = ctrl.length;
  for (let i = 0; i < n - 1; i++) {
    const p0 = ctrl[Math.max(0, i - 1)];
    const p1 = ctrl[i];
    const p2 = ctrl[i + 1];
    const p3 = ctrl[Math.min(n - 1, i + 2)];
    for (let s = 1; s <= stepsPerSeg; s++) {
      const t = s / stepsPerSeg;
      const t2 = t * t;
      const t3 = t2 * t;
      const x =
        0.5 *
        (2 * p1[0] +
          (-p0[0] + p2[0]) * t +
          (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
          (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
      const y =
        0.5 *
        (2 * p1[1] +
          (-p0[1] + p2[1]) * t +
          (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
          (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      out.push([x, y]);
    }
  }
  return out;
}

/** A word laid out on its own, before it is placed on a line. */
export type WordShape = {
  piece: PathPiece;
  // Horizontal space the word takes up on a line.
  advance: number;
};

/**
 * One word as a single cursive stroke. Unsupported characters are skipped;
 * a word with nothing supported gives null. The closing flourish is always
 * there — the path has to return to its start to be one loop — but when
 * `flourish` is false it is pen-up, so only the word is drawn.
 */
export function handwritingWord(word: string, flourish: boolean): WordShape | null {
  const chars = Array.from(word.trim());
  const pts: Pt[] = [];
  let cursorX = 0;
  let any = false;

  const append = (x: number, y: number) => {
    const sx = x - y * SLANT;
    const last = pts[pts.length - 1];
    if (!last || Math.hypot(sx - last.x, y - last.y) > 1e-4) {
      pts.push({ x: sx, y });
    }
  };

  for (const ch of chars) {
    if (ch === " ") {
      if (any) {
        const startX = cursorX;
        const spaceW = 0.72;
        const swoop = catmullRom(
          [
            [startX, -0.22],
            [startX + spaceW * 0.35, 0.08],
            [startX + spaceW * 0.7, 0.06],
            [startX + spaceW, -0.22],
          ],
          6,
        );
        for (const p of swoop) append(p[0], p[1]);
        cursorX += spaceW;
      }
      continue;
    }
    const glyph = CURSIVE_GLYPHS[ch] || CURSIVE_GLYPHS[ch.toLowerCase()];
    if (!glyph) {
      continue;
    }
    const entry = glyph.strokes[0][0];
    const entryX = cursorX + entry[0];
    const entryY = entry[1];
    if (any) {
      const last = pts[pts.length - 1];
      const prevX = last.x + last.y * SLANT;
      const prevY = last.y;
      if (Math.hypot(entryX - prevX, entryY - prevY) > 0.06) {
        const lig = catmullRom(
          [
            [prevX, prevY],
            [(prevX + entryX) * 0.5, Math.max(prevY, entryY) + 0.06],
            [entryX, entryY],
          ],
          5,
        );
        for (const p of lig) append(p[0], p[1]);
      }
    }
    for (const stroke of glyph.strokes) {
      for (const p of catmullRom(stroke, 6)) {
        append(cursorX + p[0], p[1]);
      }
    }
    cursorX += glyph.w;
    any = true;
  }

  if (!any || pts.length < 8) {
    return null;
  }

  const wordPoints: Point[] = pts.map((p) => [p.x, p.y]);
  const b = boundsOf([wordPoints])!;
  const spanW = Math.max(1.0, b.maxX - b.minX);
  const start = pts[0];
  const end = pts[pts.length - 1];
  const underY = Math.max(0.46, b.maxY + 0.3);
  const leadInX = Math.min(b.minX - 0.16, start.x - 0.22);
  const sweep = catmullRom(
    [
      [end.x, end.y],
      [b.maxX + 0.26, end.y + 0.18],
      [b.maxX + 0.08, underY + 0.02],
      [b.minX + spanW * 0.66, underY - 0.09],
      [b.minX + spanW * 0.28, underY - 0.01],
      [leadInX, underY - 0.14],
      [leadInX + 0.06, (underY + start.y) * 0.5],
      [start.x, start.y],
    ],
    10,
  );

  const raw: Point[] = wordPoints.slice();
  const rawMask: boolean[] = wordPoints.map(() => true);
  for (let i = 1; i < sweep.length; i++) {
    raw.push([sweep[i][0], sweep[i][1]]);
    rawMask.push(flourish);
  }

  const letters = Math.max(1, chars.filter((c) => c !== " ").length);
  const samples = Math.min(420, Math.max(180, Math.round((letters * 36) / 2) * 2));
  const resampled = resampleClosed(raw, samples, rawMask);
  const maxCircles = samples - 1;

  return {
    piece: {
      label: word,
      points: resampled.points,
      penDown: resampled.penDown,
      reference: [
        flourish
          ? { points: decimate(raw, REFERENCE_MAX_POINTS), closed: true }
          : { points: decimate(wordPoints, REFERENCE_MAX_POINTS), closed: false },
      ],
      circles: Math.min(Math.max(76, Math.round(maxCircles * 0.38)), maxCircles),
    },
    advance: cursorX,
  };
}

// ---------------------------------------------------------------------------
// Outline: raster → marching squares → loops
// ---------------------------------------------------------------------------

export type Raster = {
  mask: Uint8Array;
  width: number;
  height: number;
  // Raster pixels per glyph unit, and where the baseline origin sits.
  scale: number;
  originX: number;
  baselineY: number;
  advance: number;
};

const RASTER_FONT_SIZE = 132;

/** Draws a word in a font and keeps which pixels are ink. Needs a 2-D canvas. */
export function rasterizeWord(word: string, font: OutlineFont): Raster | null {
  if (typeof document === "undefined") {
    return null;
  }
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    return null;
  }
  const fontSpec = (OUTLINE_FONTS[font] || OUTLINE_FONTS.serif).replace(
    "{size}",
    String(RASTER_FONT_SIZE),
  );
  ctx.font = fontSpec;
  const measured = ctx.measureText(word);
  const pad = Math.round(RASTER_FONT_SIZE * 0.3);
  const width = Math.ceil(measured.width) + pad * 2;
  const height = Math.round(RASTER_FONT_SIZE * 1.7);
  const baselineY = Math.round(RASTER_FONT_SIZE * 1.18);
  canvas.width = width;
  canvas.height = height;
  ctx.font = fontSpec;
  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(word, pad, baselineY);

  const data = ctx.getImageData(0, 0, width, height).data;
  const mask = new Uint8Array(width * height);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      if (data[(y * width + x) * 4 + 3] >= 110) {
        mask[y * width + x] = 1;
      }
    }
  }
  const scale = RASTER_FONT_SIZE / UNITS_PER_EM;
  return {
    mask,
    width,
    height,
    scale,
    originX: pad,
    baselineY,
    advance: measured.width / scale,
  };
}

export type Loop = { pts: Pt[]; minX: number; minY: number; perim: number };

// Directed segments per 2×2 cell, ink always on the right, so every outline
// comes out as a closed loop.
// Edges: 0 = top, 1 = right, 2 = bottom, 3 = left.
const CASES: Array<Array<[number, number]>> = [
  [],
  [[2, 3]],
  [[1, 2]],
  [[1, 3]],
  [[0, 1]],
  [[0, 1], [2, 3]],
  [[0, 2]],
  [[0, 3]],
  [[3, 0]],
  [[2, 0]],
  [[3, 0], [1, 2]],
  [[1, 0]],
  [[3, 1]],
  [[2, 1]],
  [[3, 2]],
  [],
];

/** Traces every ink outline of a binary mask into smoothed closed loops, left to right. */
export function traceOutlines(mask: Uint8Array, width: number, height: number): Loop[] {
  let minGX = width;
  let maxGX = 0;
  let minGY = height;
  let maxGY = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (mask[y * width + x]) {
        if (x < minGX) minGX = x;
        if (x > maxGX) maxGX = x;
        if (y < minGY) minGY = y;
        if (y > maxGY) maxGY = y;
      }
    }
  }
  if (maxGX < minGX || maxGY < minGY) {
    return [];
  }

  const stride2 = (width + 1) * 2;
  const edgeKey = (x: number, y: number, edge: number) => {
    if (edge === 0) return 2 * y * stride2 + (2 * x + 1);
    if (edge === 1) return (2 * y + 1) * stride2 + (2 * x + 2);
    if (edge === 2) return (2 * y + 2) * stride2 + (2 * x + 1);
    return (2 * y + 1) * stride2 + 2 * x;
  };
  const at = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height ? mask[y * width + x] : 0;

  const next = new Map<number, number>();
  for (let y = minGY - 1; y <= maxGY; y++) {
    for (let x = minGX - 1; x <= maxGX; x++) {
      const code = (at(x, y) << 3) | (at(x + 1, y) << 2) | (at(x + 1, y + 1) << 1) | at(x, y + 1);
      if (code === 0 || code === 15) {
        continue;
      }
      for (const [a, b] of CASES[code]) {
        next.set(edgeKey(x, y, a), edgeKey(x, y, b));
      }
    }
  }

  const visited = new Set<number>();
  const loops: Loop[] = [];
  for (const startKey of next.keys()) {
    if (visited.has(startKey)) {
      continue;
    }
    const raw: Pt[] = [];
    let curr: number | undefined = startKey;
    let guard = 0;
    while (curr !== undefined && !visited.has(curr) && guard++ < 50000) {
      visited.add(curr);
      raw.push({ x: (curr % stride2) * 0.5, y: Math.floor(curr / stride2) * 0.5 });
      curr = next.get(curr);
    }
    if (raw.length < 10) {
      continue;
    }

    const step = raw.length > 260 ? 2 : 1;
    let pts: Pt[] = [];
    for (let i = 0; i < raw.length; i += step) {
      pts.push(raw[i]);
    }
    for (let pass = 0; pass < 2; pass++) {
      const n = pts.length;
      pts = pts.map((cur, i) => {
        const prev = pts[(i - 1 + n) % n];
        const nxt = pts[(i + 1) % n];
        return {
          x: 0.25 * prev.x + 0.5 * cur.x + 0.25 * nxt.x,
          y: 0.25 * prev.y + 0.5 * cur.y + 0.25 * nxt.y,
        };
      });
    }

    let lMinX = Infinity;
    let lMinY = Infinity;
    let perim = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const q = pts[(i + 1) % pts.length];
      if (p.x < lMinX) lMinX = p.x;
      if (p.y < lMinY) lMinY = p.y;
      perim += Math.hypot(q.x - p.x, q.y - p.y);
    }
    if (perim < 14) {
      continue;
    }
    loops.push({ pts, minX: lMinX, minY: lMinY, perim });
  }

  loops.sort((a, b) => a.minX - b.minX || a.minY - b.minY);
  return loops;
}

/** One word's outlines as a single loop, joined by pen-up bridges (`joinLoops`). */
export function outlineWord(word: string, raster: Raster): WordShape | null {
  const traced = traceOutlines(raster.mask, raster.width, raster.height);
  if (traced.length === 0) {
    return null;
  }
  const toUnits = (p: Pt): Point => [
    (p.x - raster.originX) / raster.scale,
    (p.y - raster.baselineY) / raster.scale,
  ];
  const loops = traced.map((l) => ({ perim: l.perim, pts: l.pts.map(toUnits) }));
  const { points, penDown } = joinLoops(loops, OUTLINE_BUDGET);
  const maxCircles = points.length - 1;
  return {
    piece: {
      label: word,
      points,
      penDown,
      reference: loops.map((l) => ({
        points: decimate(l.pts, REFERENCE_MAX_POINTS),
        closed: true,
      })),
      circles: Math.min(Math.max(120, Math.round(maxCircles * 0.45)), maxCircles),
    },
    advance: raster.advance,
  };
}

/** One traced outline in drawing units; `perim` only weighs it against the others. */
export type UnitLoop = { perim: number; pts: Point[] };

/**
 * How many samples a joined set of outlines gets: `perLoop` for each outline,
 * kept between `min` and `max`, then shared out by length.
 */
export type SampleBudget = { min: number; max: number; perLoop: number };

const OUTLINE_BUDGET: SampleBudget = { min: 260, max: 540, perLoop: 46 };

/**
 * Several outlines as a single loop: each outline in turn, closed on itself,
 * then a short eased pen-up bridge to the next one. The bridges are what let
 * one Fourier series write several separate shapes. Rotates each outline to
 * start where the previous one ends, in place.
 */
export function joinLoops(
  loops: UnitLoop[],
  budget: SampleBudget,
): { points: Point[]; penDown: boolean[] } {
  // Start each outline at the vertex nearest to where the previous one ends.
  for (let i = 1; i < loops.length; i++) {
    const anchor = loops[i - 1].pts[0];
    const pts = loops[i].pts;
    let best = 0;
    let bestD = Infinity;
    for (let j = 0; j < pts.length; j++) {
      const d = Math.hypot(pts[j][0] - anchor[0], pts[j][1] - anchor[1]);
      if (d < bestD) {
        bestD = d;
        best = j;
      }
    }
    if (best > 0) {
      loops[i].pts = pts.slice(best).concat(pts.slice(0, best));
    }
  }

  const n = loops.length;
  const bridgeCount = n > 1 ? 5 : 0;
  const bridgeTotal = n * bridgeCount;
  const target = Math.min(
    budget.max,
    Math.max(budget.min, Math.round((n * budget.perLoop + bridgeTotal) / 2) * 2),
  );
  const forOutlines = Math.max(n * 12, target - bridgeTotal);
  const totalPerim = loops.reduce((acc, l) => acc + l.perim, 0);

  const points: Point[] = [];
  const penDown: boolean[] = [];
  for (let i = 0; i < n; i++) {
    const count = Math.max(12, Math.round((loops[i].perim / totalPerim) * forOutlines));
    const loop = resampleClosed(loops[i].pts, count).points;
    for (const p of loop) {
      points.push(p);
      penDown.push(true);
    }
    // Back onto the outline's start; the bridge after it is pen-up.
    points.push([loop[0][0], loop[0][1]]);
    penDown.push(true);
    if (bridgeCount > 0) {
      const from = loop[0];
      const to = loops[(i + 1) % n].pts[0];
      for (let b = 1; b <= bridgeCount; b++) {
        const u = b / (bridgeCount + 1);
        const ease = 0.5 - 0.5 * Math.cos(Math.PI * u);
        points.push([from[0] + (to[0] - from[0]) * ease, from[1] + (to[1] - from[1]) * ease]);
        penDown.push(false);
      }
    }
  }
  if (points.length % 2 === 1) {
    points.push([...points[points.length - 1]] as Point);
    penDown.push(penDown[penDown.length - 1]);
  }
  return { points, penDown };
}

// ---------------------------------------------------------------------------
// Sentences: one piece per word, placed on lines
// ---------------------------------------------------------------------------

export type TextPathOptions = {
  mode: TextPathMode;
  font: OutlineFont;
  words: boolean;
  wrap: number;
  flourish: boolean;
};

const SPACE: Record<TextPathMode, number> = { handwriting: 0.95, outline: 0.75 };
const LINE_HEIGHT: Record<TextPathMode, number> = { handwriting: 3.4, outline: 3.0 };

function translate(piece: PathPiece, dx: number, dy: number): PathPiece {
  const move = (p: Point): Point => [p[0] + dx, p[1] + dy];
  return {
    ...piece,
    points: piece.points.map(move),
    reference: piece.reference?.map((r) => ({ ...r, points: r.points.map(move) })),
  };
}

/**
 * Splits `text` into words (or keeps it whole), shapes each, and places them on
 * lines no wider than `wrap` glyph units — about one letter each. Words that
 * have nothing drawable in them are left out. `shape` is injectable so the
 * layout can be tested without a canvas.
 */
export function layoutText(
  text: string,
  options: TextPathOptions,
  shape: (word: string) => WordShape | null = (word) => shapeWord(word, options),
): PathSet | null {
  const trimmed = (text || "").trim();
  if (!trimmed) {
    return null;
  }
  const words = options.words ? trimmed.split(/\s+/) : [trimmed];
  const space = SPACE[options.mode];
  const lineHeight = LINE_HEIGHT[options.mode];
  const wrap = options.wrap > 0 ? options.wrap : Infinity;

  const pieces: PathPiece[] = [];
  let x = 0;
  let line = 0;
  for (const word of words) {
    const shaped = shape(word);
    if (!shaped) {
      continue;
    }
    if (x > 0 && x + shaped.advance > wrap) {
      x = 0;
      line++;
    }
    pieces.push(translate(shaped.piece, x, line * lineHeight));
    x += shaped.advance + space;
  }
  if (pieces.length === 0) {
    return null;
  }

  const bounds: Bounds = boundsOf(
    pieces.flatMap((p) => [p.points, ...(p.reference ?? []).map((r) => r.points)]),
  )!;
  return { bounds, pieces };
}

export function shapeWord(word: string, options: TextPathOptions): WordShape | null {
  if (options.mode === "handwriting") {
    return handwritingWord(word, options.flourish);
  }
  const raster = rasterizeWord(word, options.font);
  return raster ? outlineWord(word, raster) : null;
}
