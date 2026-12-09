/**
 * Service Documentation
 * Service ID: hookup.to/service/fourier-series
 * Service Name: Fourier Series
 * Key Config: samples
 * IO: in=path set { pieces: [{ points, penDown? }] } | one path { points } | point array
 *     -> out={ bounds, pieces: [{ label, dc, terms: [{ freq, amp, phase }], energy, penDown, reference, circles }] }
 *
 * Turns closed 2-D paths into rotating circles — the complex DFT of each path,
 * read as x + iy, largest circle first. Everything a piece carries besides its
 * points (label, pen-up mask, reference lines, suggested circle count) passes
 * through untouched.
 */

import { AppInstance, ServiceClass } from "hkp-frontend/src/types";
import ServiceBase from "./ServiceBase";
import FourierSeriesUI from "./FourierSeriesUI";
import {
  PathPiece,
  Point,
  SeriesPiece,
  SeriesSet,
  boundsOf,
  complexDFT,
  resampleClosed,
  toPoint,
} from "./epicycles/fourier";

const serviceId = "hookup.to/service/fourier-series";
const serviceName = "Fourier Series";

// Above this, the O(N²) transform starts to be felt on every input.
const MAX_SAMPLES = 2048;

type State = {
  // Resamples every path to this many points, evenly spaced along it, before
  // the transform. 0 takes the points as they come.
  samples: number;
};

function pointsOf(value: unknown): Point[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const out: Point[] = [];
  for (const v of value) {
    const p = toPoint(v);
    if (p) {
      out.push(p);
    }
  }
  return out;
}

/** Reads whatever shape of path came in as a list of pieces. */
export function piecesOf(input: unknown): PathPiece[] | null {
  if (!input || typeof input !== "object") {
    return null;
  }
  if (Array.isArray(input)) {
    const points = pointsOf(input);
    return points && points.length > 0 ? [{ points }] : null;
  }
  const obj = input as Record<string, unknown>;
  if (Array.isArray(obj.pieces)) {
    const pieces: PathPiece[] = [];
    for (const raw of obj.pieces) {
      const piece = piecesOf(raw)?.[0];
      if (piece) {
        pieces.push(piece);
      }
    }
    return pieces.length > 0 ? pieces : null;
  }
  const points = pointsOf(obj.points);
  if (!points || points.length === 0) {
    return null;
  }
  return [
    {
      ...(obj as Partial<PathPiece>),
      points,
      penDown: Array.isArray(obj.penDown)
        ? (obj.penDown as unknown[]).map((v) => !!v)
        : undefined,
    },
  ];
}

export function seriesOf(pieces: PathPiece[], samples: number): SeriesSet {
  const out: SeriesPiece[] = pieces.map((piece) => {
    const sampled =
      samples > 0
        ? resampleClosed(piece.points, Math.min(samples, MAX_SAMPLES), piece.penDown)
        : {
            points: piece.points.slice(0, MAX_SAMPLES),
            penDown: piece.penDown?.slice(0, MAX_SAMPLES),
          };
    const { dc, terms, energy } = complexDFT(sampled.points);
    const { points: _points, ...rest } = piece;
    return {
      ...rest,
      dc,
      terms,
      energy,
      penDown: sampled.penDown,
    };
  });
  const bounds = boundsOf(
    pieces.flatMap((p) => [p.points, ...(p.reference ?? []).map((r) => r.points)]),
  ) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  return { bounds, pieces: out };
}

export class FourierSeries extends ServiceBase<State> {
  constructor(app: AppInstance, board: string, descriptor: ServiceClass, id: string) {
    super(app, board, descriptor, id, { samples: 0 });
  }

  configure(config: Partial<State>) {
    if (config?.samples !== undefined && Number.isFinite(Number(config.samples))) {
      this.state.samples = Math.max(0, Math.min(MAX_SAMPLES, Math.round(Number(config.samples))));
      this.app.notify(this, { samples: this.state.samples });
    }
  }

  process(input: unknown): SeriesSet | null {
    const pieces = piecesOf(input);
    if (!pieces) {
      return null;
    }
    const result = seriesOf(pieces, this.state.samples);
    const inputBounds = (input as { bounds?: SeriesSet["bounds"] })?.bounds;
    if (inputBounds && typeof inputBounds === "object") {
      result.bounds = inputBounds;
    }
    this.app.notify(this, {
      summary: result.pieces.map((p) => ({ label: p.label, circles: p.terms.length })),
    });
    return result;
  }
}

export default {
  serviceName,
  serviceId,
  create: (app: AppInstance, board: string, descriptor: ServiceClass, id: string) =>
    new FourierSeries(app, board, descriptor, id),
  createUI: FourierSeriesUI,
};
