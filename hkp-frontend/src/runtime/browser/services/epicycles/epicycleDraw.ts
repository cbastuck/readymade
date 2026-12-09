/**
 * Draws one frame of an Epicycles service, in the look of the Fourier
 * epicycles prototype: a dark field with a dot grid, the source drawn faintly
 * dashed, finished words in amber ink, and for the word being written its
 * circles in cyan (counter-clockwise) and violet (clockwise), a glowing trace
 * and a radiant pen tip.
 *
 * Shared by the service's panel and the facade's `epicycles` widget. One
 * renderer per canvas: it caches each word's reconstructed curve as a Path2D
 * and rebuilds only when the words, the circle count or the canvas size change.
 */

import type { EpicyclesFrame } from "../Epicycles";
import { positionAt } from "./clock";
import {
  Point,
  SeriesPiece,
  circlesFor,
  energyRatio,
  evaluateSeries,
  formatEnergy,
  formatShapeError,
  shapeError,
} from "./fourier";
import { DEFAULT_BACKGROUND, Ink, Scheme, inkFor, schemeFor } from "./colors";

const TWO_PI = Math.PI * 2;
// Points per lap of each reconstructed curve.
const CURVE_RESOLUTION = 720;

/**
 * Pen state along the reconstructed curve. A point is inked only when the
 * samples on both sides of it are — so the bridges between letters, which pass
 * from inked to lifted and back, stay cleanly lifted.
 */
export function curveMask(penDown: boolean[] | undefined, resolution: number): boolean[] | null {
  if (!penDown || penDown.length === 0 || penDown.every(Boolean)) {
    return null;
  }
  const n = penDown.length;
  const out = new Array<boolean>(resolution);
  for (let i = 0; i < resolution; i++) {
    const i0 = Math.floor((i / resolution) * n) % n;
    out[i] = penDown[i0] && penDown[(i0 + 1) % n];
  }
  return out;
}

type Transform = { s: number; ox: number; oy: number };

type CachedPiece = {
  circles: number;
  // Reconstructed curve in drawing units, one point per CURVE_RESOLUTION step.
  curve: Point[];
  mask: boolean[] | null;
  // The whole curve in canvas pixels, ready to stroke.
  full: Path2D;
  reference: Path2D | null;
  energy: number;
};

export class EpicycleRenderer {
  private key = "";
  private pieces: CachedPiece[] = [];
  private transform: Transform = { s: 1, ox: 0, oy: 0 };

  draw(ctx: CanvasRenderingContext2D, width: number, height: number, frame: EpicyclesFrame | null) {
    const { scheme, ink } = this.colors(
      frame?.state.background ?? DEFAULT_BACKGROUND,
      frame?.state.ink ?? "",
    );
    drawBackground(ctx, width, height, scheme);
    const series = frame?.series;
    if (!frame || !series || series.pieces.length === 0) {
      drawHint(ctx, width, height, "Waiting for something to draw", scheme);
      return;
    }

    const { state } = frame;
    const key = `${frame.version}|${width}|${height}|${state.circles}|${state.penLift}`;
    if (key !== this.key) {
      this.rebuild(frame, width, height);
      this.key = key;
    }
    const { s, ox, oy } = this.transform;
    const count = series.pieces.length;
    const pos = positionAt(frame.phase, count, state.loop);
    // A flipbook shows one frame at a time, whole from the start.
    const shown = state.flipbook ? [this.pieces[pos.piece]] : this.pieces;
    const firstLap = state.flipbook ? false : pos.firstLap;

    if (state.showOriginal) {
      ctx.save();
      ctx.strokeStyle = scheme.original;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 5]);
      for (const piece of shown) {
        if (piece.reference) {
          ctx.stroke(piece.reference);
        }
      }
      ctx.restore();
    }

    // Words already written.
    if (!state.flipbook) {
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (let i = 0; i < pos.piece; i++) {
        strokeFinished(ctx, this.pieces[i].full, ink);
      }
      ctx.restore();
    }

    // The word being written.
    const active = series.pieces[pos.piece];
    const cached = this.pieces[pos.piece];
    const tip = evaluateSeries(active.dc, active.terms, pos.t, cached.circles);
    const tipPx: Point = [ox + tip[0] * s, oy + tip[1] * s];
    drawTrace(ctx, cached, pos.t, firstLap, tipPx, this.transform, ink);
    drawCircles(ctx, active, cached.circles, pos.t, state.showEpicycles, this.transform, scheme, ink);

    drawStatus(ctx, active, cached, pos.piece, count, scheme);
  }

  private colorKey = "";
  private colorCache: { scheme: Scheme; ink: Ink } | null = null;

  private colors(background: string, inkColor: string) {
    const key = `${background}|${inkColor}`;
    if (!this.colorCache || key !== this.colorKey) {
      this.colorCache = { scheme: schemeFor(background), ink: inkFor(inkColor) };
      this.colorKey = key;
    }
    return this.colorCache;
  }

  private rebuild(frame: EpicyclesFrame, width: number, height: number) {
    const series = frame.series!;
    const { bounds } = series;
    const bw = Math.max(1e-6, bounds.maxX - bounds.minX);
    const bh = Math.max(1e-6, bounds.maxY - bounds.minY);
    const margin = Math.max(18, Math.min(width, height) * 0.08);
    const s = Math.max(
      1e-6,
      Math.min((width - 2 * margin) / bw, (height - 2 * margin - 18) / bh),
    );
    const ox = width / 2 - ((bounds.minX + bounds.maxX) / 2) * s;
    const oy = height / 2 + 9 - ((bounds.minY + bounds.maxY) / 2) * s;
    this.transform = { s, ox, oy };

    this.pieces = series.pieces.map((piece) => {
      const circles = circlesFor(piece, frame.state.circles);
      const curve: Point[] = new Array(CURVE_RESOLUTION);
      for (let i = 0; i < CURVE_RESOLUTION; i++) {
        curve[i] = evaluateSeries(piece.dc, piece.terms, (i / CURVE_RESOLUTION) * TWO_PI, circles);
      }
      const mask = frame.state.penLift ? curveMask(piece.penDown, CURVE_RESOLUTION) : null;
      return {
        circles,
        curve,
        mask,
        full: fullPath(curve, mask, this.transform),
        reference: referencePath(piece, this.transform),
        energy: energyRatio(piece.terms, piece.energy, circles),
      };
    });
  }
}

function px(p: Point, { s, ox, oy }: Transform): Point {
  return [ox + p[0] * s, oy + p[1] * s];
}

function fullPath(curve: Point[], mask: boolean[] | null, tf: Transform): Path2D {
  const path = new Path2D();
  if (!mask) {
    curve.forEach((p, i) => {
      const [x, y] = px(p, tf);
      if (i === 0) path.moveTo(x, y);
      else path.lineTo(x, y);
    });
    path.closePath();
    return path;
  }
  // Starts at a lifted point where there is one, so a stroke that wraps
  // around the end of the lap is not cut in two.
  const start = Math.max(0, mask.indexOf(false));
  let drawing = false;
  for (let k = 0; k <= curve.length; k++) {
    const i = (start + k) % curve.length;
    if (mask[i]) {
      const [x, y] = px(curve[i], tf);
      if (drawing) path.lineTo(x, y);
      else path.moveTo(x, y);
      drawing = true;
    } else {
      drawing = false;
    }
  }
  return path;
}

function referencePath(piece: SeriesPiece, tf: Transform): Path2D | null {
  if (!piece.reference || piece.reference.length === 0) {
    return null;
  }
  const path = new Path2D();
  for (const line of piece.reference) {
    if (line.points.length < 2) {
      continue;
    }
    line.points.forEach((p, i) => {
      const [x, y] = px(p, tf);
      if (i === 0) path.moveTo(x, y);
      else path.lineTo(x, y);
    });
    if (line.closed) {
      path.closePath();
    }
  }
  return path;
}

function strokeFinished(ctx: CanvasRenderingContext2D, path: Path2D, ink: Ink) {
  ctx.strokeStyle = ink.at(0.16);
  ctx.lineWidth = 6.5;
  ctx.stroke(path);
  ctx.strokeStyle = ink.at(0.68);
  ctx.lineWidth = 2.1;
  ctx.stroke(path);
}

/** The curve between two indices, lifting the pen where the mask says. */
function rangePath(
  curve: Point[],
  mask: boolean[] | null,
  startStep: number,
  steps: number,
  tip: Point,
  tf: Transform,
): Path2D {
  const res = curve.length;
  const path = new Path2D();
  let drawing = false;
  let last = -1;
  for (let k = 0; k <= steps; k++) {
    const i = (((startStep + k) % res) + res) % res;
    last = i;
    if (!mask || mask[i]) {
      const [x, y] = px(curve[i], tf);
      if (drawing) path.lineTo(x, y);
      else path.moveTo(x, y);
      drawing = true;
    } else {
      drawing = false;
    }
  }
  if (drawing && (!mask || (last >= 0 && mask[last]))) {
    path.lineTo(tip[0], tip[1]);
  }
  return path;
}

function drawTrace(
  ctx: CanvasRenderingContext2D,
  piece: CachedPiece,
  t: number,
  firstLap: boolean,
  tip: Point,
  tf: Transform,
  ink: Ink,
) {
  const res = piece.curve.length;
  const index = Math.floor((t / TWO_PI) * res);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // A faint preview of the whole word, so a change of circle count shows at once.
  ctx.strokeStyle = firstLap ? ink.at(0.12) : ink.at(0.22);
  ctx.lineWidth = 1.4;
  ctx.stroke(piece.full);

  if (firstLap) {
    const path = rangePath(piece.curve, piece.mask, 0, Math.min(index, res - 1), tip, tf);
    ctx.strokeStyle = ink.at(0.24);
    ctx.lineWidth = 7.5;
    ctx.stroke(path);
    ctx.strokeStyle = ink.trace;
    ctx.lineWidth = 2.4;
    ctx.stroke(path);
  } else {
    strokeFinished(ctx, piece.full, ink);
    // A bright ribbon following the pen over the last quarter lap.
    const tail = Math.floor(res * 0.24);
    const path = rangePath(piece.curve, piece.mask, index - tail, tail, tip, tf);
    ctx.strokeStyle = ink.ribbonGlow;
    ctx.lineWidth = 7.5;
    ctx.stroke(path);
    ctx.strokeStyle = ink.ribbon;
    ctx.lineWidth = 2.6;
    ctx.stroke(path);
  }
  ctx.restore();
}

function drawCircles(
  ctx: CanvasRenderingContext2D,
  piece: SeriesPiece,
  circles: number,
  t: number,
  showCircles: boolean,
  tf: Transform,
  scheme: Scheme,
  ink: Ink,
) {
  let [x, y] = px(piece.dc, tf);
  const limit = Math.min(circles, piece.terms.length);
  ctx.save();

  if (showCircles) {
    ctx.fillStyle = scheme.anchor;
    ctx.beginPath();
    ctx.arc(x, y, 2.5, 0, TWO_PI);
    ctx.fill();
  }

  for (let i = 0; i < limit; i++) {
    const term = piece.terms[i];
    const prevX = x;
    const prevY = y;
    const angle = term.freq * t + term.phase;
    const r = term.amp * tf.s;
    x += r * Math.cos(angle);
    y += r * Math.sin(angle);

    if (showCircles && r >= 0.4) {
      const ccw = term.freq > 0;
      const alpha = Math.min(1, 0.22 + Math.sqrt(r) * 0.055);

      ctx.strokeStyle = `rgba(${ccw ? scheme.ccwRing : scheme.cwRing}, ${(0.28 * alpha).toFixed(3)})`;
      ctx.lineWidth = r > 18 ? 1.2 : 0.9;
      ctx.beginPath();
      ctx.arc(prevX, prevY, r, 0, TWO_PI);
      ctx.stroke();

      ctx.strokeStyle = `rgba(${ccw ? scheme.ccwArm : scheme.cwArm}, ${(0.62 * alpha).toFixed(3)})`;
      ctx.lineWidth = r > 18 ? 1.35 : 1.0;
      ctx.beginPath();
      ctx.moveTo(prevX, prevY);
      ctx.lineTo(x, y);
      ctx.stroke();

      if (r > 6) {
        ctx.fillStyle = scheme.pin;
        ctx.beginPath();
        ctx.arc(x, y, 1.6, 0, TWO_PI);
        ctx.fill();
      }
    }
  }

  const glow = ctx.createRadialGradient(x, y, 0, x, y, 16);
  glow.addColorStop(0, ink.tipGlow);
  glow.addColorStop(0.35, ink.at(0.55));
  glow.addColorStop(1, ink.at(0));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(x, y, 16, 0, TWO_PI);
  ctx.fill();

  ctx.fillStyle = ink.tip;
  ctx.beginPath();
  ctx.arc(x, y, 3.4, 0, TWO_PI);
  ctx.fill();
  ctx.restore();
}

export function drawBackground(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  scheme: Scheme,
) {
  const cx = w * 0.5;
  const cy = h * 0.42;
  const reach = Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy));
  const bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, reach);
  bg.addColorStop(0, scheme.centre);
  bg.addColorStop(0.72, scheme.edge);
  bg.addColorStop(1, scheme.edge);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const spacing = 32;
  const offX = (w % spacing) * 0.5;
  const offY = (h % spacing) * 0.5;
  ctx.fillStyle = scheme.grid;
  for (let y = offY; y < h; y += spacing) {
    for (let x = offX; x < w; x += spacing) {
      ctx.fillRect(x - 0.6, y - 0.6, 1.2, 1.2);
    }
  }

  ctx.strokeStyle = scheme.axes;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(w * 0.5, 0);
  ctx.lineTo(w * 0.5, h);
  ctx.moveTo(0, h * 0.48);
  ctx.lineTo(w, h * 0.48);
  ctx.stroke();
}

const FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, Helvetica, Arial, sans-serif';

function drawHint(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  text: string,
  scheme: Scheme,
) {
  ctx.save();
  ctx.fillStyle = scheme.hint;
  ctx.font = `13px ${FONT}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, w / 2, h / 2);
  ctx.restore();
}

function drawStatus(
  ctx: CanvasRenderingContext2D,
  piece: SeriesPiece,
  cached: CachedPiece,
  index: number,
  count: number,
  scheme: Scheme,
) {
  const parts = [
    count > 1 ? `${index + 1} / ${count}` : null,
    piece.label ? `“${piece.label}”` : null,
    `${cached.circles} / ${piece.terms.length} circles`,
    `${formatEnergy(cached.energy)} energy`,
    `${formatShapeError(shapeError(cached.energy))} shape error`,
  ].filter(Boolean);
  ctx.save();
  ctx.font = `12px ${FONT}`;
  ctx.textBaseline = "top";
  ctx.fillStyle = scheme.text;
  ctx.fillText(parts.join("  ·  "), 12, 10);
  ctx.restore();
}
