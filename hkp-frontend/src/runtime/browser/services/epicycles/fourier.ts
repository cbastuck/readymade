/**
 * The maths behind epicycles, shared by Text Path, Fourier Series and the
 * Epicycles renderer. Pure functions over plain data, so they run anywhere and
 * are tested without a DOM.
 *
 * A closed 2-D path sampled at N points is read as N complex numbers x + iy.
 * Its discrete Fourier transform gives one rotating circle per frequency; added
 * tip to tail, the circles retrace the path as their common angle t goes once
 * around 0 … 2π.
 */

export type Point = [number, number];

export type Term = {
  // Turns per lap; negative turns clockwise.
  freq: number;
  // Radius of the circle.
  amp: number;
  // Angle at t = 0.
  phase: number;
};

export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

/** One path to be drawn: what Text Path emits per word. */
export type PathPiece = {
  label?: string;
  // Samples of one closed loop, in drawing units.
  points: Point[];
  // Per sample: whether the pen touches the paper on the way to the next one.
  // Absent means always.
  penDown?: boolean[];
  // What the path was made from, drawn faintly underneath for comparison.
  reference?: ReferenceLine[];
  // How many circles show this piece well; a renderer may use it as default.
  circles?: number;
};

export type ReferenceLine = { points: Point[]; closed: boolean };

/** One path as circles: what Fourier Series emits per piece. */
export type SeriesPiece = {
  label?: string;
  // Centre the circles turn about (the frequency-0 term).
  dc: Point;
  // Largest first.
  terms: Term[];
  // Sum of amp² over all terms, to say how much of the shape the first K keep.
  energy: number;
  penDown?: boolean[];
  reference?: ReferenceLine[];
  circles?: number;
};

export type PathSet = { bounds?: Bounds; pieces: PathPiece[] };
export type SeriesSet = { bounds: Bounds; pieces: SeriesPiece[] };

const TWO_PI = Math.PI * 2;

/** Accepts `[x, y]` or `{ x, y }`; anything else is skipped. */
export function toPoint(value: unknown): Point | null {
  if (Array.isArray(value) && value.length >= 2) {
    const x = Number(value[0]);
    const y = Number(value[1]);
    return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
  }
  if (value && typeof value === "object") {
    const { x, y } = value as { x?: unknown; y?: unknown };
    const nx = Number(x);
    const ny = Number(y);
    return Number.isFinite(nx) && Number.isFinite(ny) ? [nx, ny] : null;
  }
  return null;
}

/**
 * Resamples a closed polyline to `count` points spaced evenly by arc length.
 * The closing edge back to the first point is part of the loop. When a mask is
 * given, each new sample takes the pen state of the vertex its segment starts
 * from, so a pen lift stays where it was.
 */
export function resampleClosed(
  points: Point[],
  count: number,
  penDown?: boolean[],
): { points: Point[]; penDown?: boolean[] } {
  if (points.length === 0 || count <= 0) {
    return { points: [], penDown: penDown ? [] : undefined };
  }
  if (points.length === 1) {
    return {
      points: Array.from({ length: count }, () => [points[0][0], points[0][1]] as Point),
      penDown: penDown ? Array.from({ length: count }, () => penDown[0] ?? true) : undefined,
    };
  }

  const pts = points.slice();
  const mask = penDown ? penDown.slice(0, points.length) : undefined;
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (Math.hypot(first[0] - last[0], first[1] - last[1]) > 1e-9) {
    pts.push(first);
    mask?.push(true);
  }

  const cum = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) {
    cum[i] = cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  const total = cum[pts.length - 1];
  if (total < 1e-12) {
    return resampleClosed([pts[0]], count, penDown);
  }

  const out: Point[] = new Array(count);
  const outMask: boolean[] | undefined = mask ? new Array(count) : undefined;
  let seg = 0;
  for (let i = 0; i < count; i++) {
    const target = (i / count) * total;
    while (seg < pts.length - 2 && cum[seg + 1] < target) {
      seg++;
    }
    const len = cum[seg + 1] - cum[seg];
    const a = len > 1e-12 ? (target - cum[seg]) / len : 0;
    out[i] = [
      pts[seg][0] + (pts[seg + 1][0] - pts[seg][0]) * a,
      pts[seg][1] + (pts[seg + 1][1] - pts[seg][1]) * a,
    ];
    if (outMask && mask) {
      outMask[i] = mask[seg] ?? true;
    }
  }
  return { points: out, penDown: outMask };
}

/**
 * Complex DFT with centred frequencies k in [-⌊(N-1)/2⌋, ⌊N/2⌋], the smallest
 * band that reproduces the samples, so the curve between them stays smooth.
 * Terms come back largest first, which is the order a renderer drops them in.
 */
export function complexDFT(points: Point[]): {
  dc: Point;
  terms: Term[];
  energy: number;
} {
  const N = points.length;
  if (N === 0) {
    return { dc: [0, 0], terms: [], energy: 0 };
  }
  const kMin = -Math.floor((N - 1) / 2);
  const kMax = Math.floor(N / 2);
  let dc: Point = [0, 0];
  const terms: Term[] = [];
  let energy = 0;

  for (let k = kMin; k <= kMax; k++) {
    let re = 0;
    let im = 0;
    const base = (-TWO_PI * k) / N;
    for (let n = 0; n < N; n++) {
      const phi = base * n;
      const c = Math.cos(phi);
      const s = Math.sin(phi);
      const [x, y] = points[n];
      re += x * c - y * s;
      im += x * s + y * c;
    }
    re /= N;
    im /= N;
    if (k === 0) {
      dc = [re, im];
    } else {
      const amp = Math.hypot(re, im);
      terms.push({ freq: k, amp, phase: Math.atan2(im, re) });
      energy += amp * amp;
    }
  }
  terms.sort((a, b) => b.amp - a.amp);
  return { dc, terms, energy };
}

/** The point the first `count` circles reach at angle t. */
export function evaluateSeries(
  dc: Point,
  terms: Term[],
  t: number,
  count: number,
): Point {
  let x = dc[0];
  let y = dc[1];
  const limit = Math.min(count, terms.length);
  for (let i = 0; i < limit; i++) {
    const { freq, amp, phase } = terms[i];
    const angle = freq * t + phase;
    x += amp * Math.cos(angle);
    y += amp * Math.sin(angle);
  }
  return [x, y];
}

/** Share of the shape's energy the first `count` circles carry, 0 … 1. */
export function energyRatio(terms: Term[], energy: number, count: number): number {
  if (energy <= 1e-12 || terms.length === 0) {
    return 1;
  }
  let captured = 0;
  const limit = Math.min(count, terms.length);
  for (let i = 0; i < limit; i++) {
    captured += terms[i].amp * terms[i].amp;
  }
  return Math.min(1, captured / energy);
}

/**
 * The energy share as a percentage, with as many decimals as it takes not to
 * round up: a few dozen circles already carry 99.9 % of a word, and the rest
 * is what the detail is made of, so "100 %" is kept for all of them.
 */
export function formatEnergy(ratio: number): string {
  if (ratio >= 1 - 1e-12) {
    return "100%";
  }
  const decimals = Math.min(3, Math.max(1, Math.ceil(-Math.log10(1 - ratio)) - 1));
  const scale = 10 ** decimals;
  return `${(Math.floor(ratio * 100 * scale) / scale).toFixed(decimals)}%`;
}

/**
 * How far the drawn circles' curve is from the original, relative to the
 * shape's size: the RMS distance between the two over the RMS distance of the
 * original from its centre. The circles left out carry exactly the squared
 * error (Parseval), so this is √(1 − energy share) — and unlike the energy it
 * still moves while the drawing visibly improves: a word at 99.8 % energy is
 * still 4 % off.
 */
export function shapeError(energyShare: number): number {
  return Math.sqrt(Math.max(0, 1 - energyShare));
}

export function formatShapeError(error: number): string {
  if (error < 1e-6) {
    return "0%";
  }
  const percent = error * 100;
  return `${percent.toFixed(percent < 0.1 ? 2 : 1)}%`;
}

/** How many circles to draw for a piece: the setting, else what the piece asks. */
export function circlesFor(
  piece: Pick<SeriesPiece, "terms" | "circles">,
  setting: number,
): number {
  const max = piece.terms.length;
  if (setting > 0) {
    return Math.min(setting, max);
  }
  if (piece.circles && piece.circles > 0) {
    return Math.min(piece.circles, max);
  }
  return Math.min(Math.max(100, Math.round(max * 0.42)), max);
}

export function boundsOf(lines: Point[][]): Bounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const line of lines) {
    for (const [x, y] of line) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

/** Keeps at most `max` points of a line, evenly spaced along its indices. */
export function decimate(points: Point[], max: number): Point[] {
  if (points.length <= max) {
    return points;
  }
  const out: Point[] = [];
  const step = points.length / max;
  for (let i = 0; i < max; i++) {
    out.push(points[Math.floor(i * step)]);
  }
  return out;
}
