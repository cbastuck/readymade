/**
 * Service Documentation
 * Service ID: hookup.to/service/figure
 * Service Name: Figure
 * Key Config: figure (stickman | car | oldman), frames
 * IO: in=anything (a figure's name switches to it) -> out={ bounds, pieces: [{ label, points, reference, circles }] }
 *
 * A little animated figure — a stickman walking in the park, a bouncy car, a
 * talking old man — as one closed line per frame, all in one frame of
 * reference. Fourier Series turns each frame into circles and Epicycles, as a
 * flipbook, plays them one after the other.
 */

import { AppInstance, ServiceClass } from "hkp-frontend/src/types";
import ServiceBase from "./ServiceBase";
import FigureUI from "./FigureUI";
import {
  FIGURE_NAMES,
  FIGURE_TITLES,
  FigureName,
  MAX_FRAMES,
  MIN_FRAMES,
} from "./figure-names";
import { figureFrame } from "./epicycles/figures";
import { PathSet, boundsOf, resampleClosed } from "./epicycles/fourier";

const serviceId = "hookup.to/service/figure";
const serviceName = "Figure";

// Every frame is resampled to this many points, evenly along its line, so
// each has as many circles as the next.
const SAMPLES = 256;
// The circles a frame needs to read clearly — the prototype's start.
const CIRCLES = 72;

type State = {
  figure: FigureName;
  // Frames per loop of the figure's movement.
  frames: number;
};

export function isFigure(value: unknown): value is FigureName {
  return typeof value === "string" && (FIGURE_NAMES as readonly string[]).includes(value);
}

/** `figure` cut into `frames` frames, one closed line each. */
export function figurePaths(figure: FigureName, frames: number): PathSet {
  const outlines = Array.from({ length: frames }, (_, i) => figureFrame(figure, i / frames));
  return {
    bounds: boundsOf(outlines) ?? undefined,
    pieces: outlines.map((outline) => ({
      label: FIGURE_TITLES[figure],
      points: resampleClosed(outline, SAMPLES).points,
      reference: [{ points: outline, closed: true }],
      circles: CIRCLES,
    })),
  };
}

export class Figure extends ServiceBase<State> {
  // Whether this session has drawn yet, so a change of figure redraws — but
  // restoring a saved board does not emit on its own.
  private drawn = false;

  constructor(app: AppInstance, board: string, descriptor: ServiceClass, id: string) {
    super(app, board, descriptor, id, { figure: "stickman", frames: 16 });
  }

  configure(config: Partial<State>) {
    const { figure, frames } = config || {};
    const changed: Partial<State> = {};
    if (figure !== undefined) {
      if (!isFigure(figure)) {
        this.pushErrorNotification(
          `There is no figure "${figure}" — try ${FIGURE_NAMES.join(", ")}`,
        );
      } else if (figure !== this.state.figure) {
        this.state.figure = figure;
        changed.figure = figure;
      }
    }
    if (frames !== undefined && Number.isFinite(Number(frames))) {
      const value = Math.max(MIN_FRAMES, Math.min(MAX_FRAMES, Math.round(Number(frames))));
      if (value !== this.state.frames) {
        this.state.frames = value;
        changed.frames = value;
      }
    }
    if (Object.keys(changed).length === 0) {
      return;
    }
    this.app.notify(this, changed);
    if (this.drawn) {
      this.app.next(this, this.draw());
    }
  }

  draw(): PathSet {
    this.drawn = true;
    return figurePaths(this.state.figure, this.state.frames);
  }

  // Anything that arrives draws the figure; a figure's name switches to it first.
  process(input: unknown): PathSet {
    const name = typeof input === "string" ? input.trim().toLowerCase() : input;
    if (isFigure(name) && name !== this.state.figure) {
      this.state.figure = name;
      this.app.notify(this, { figure: name });
    }
    return this.draw();
  }
}

export default {
  serviceName,
  serviceId,
  create: (app: AppInstance, board: string, descriptor: ServiceClass, id: string) =>
    new Figure(app, board, descriptor, id),
  createUI: FigureUI,
};
