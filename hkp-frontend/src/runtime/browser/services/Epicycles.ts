/**
 * Service Documentation
 * Service ID: hookup.to/service/epicycles
 * Service Name: Epicycles
 * Key Config: playing, speed, cycleSeconds, circles, showOriginal, showEpicycles, penLift, loop
 * Commands (configure): restart: true; any on/off setting also takes "toggle"
 * IO: in={ bounds, pieces: [{ dc, terms, ... }] } (Fourier Series output)
 *     -> out=lap events, emitted as they happen:
 *        { event: "lap", piece, label, lap } and { event: "complete", labels }
 *
 * Draws rotating circles writing out each piece in turn, one lap per piece,
 * finished pieces staying on the page. The service keeps the clock — when the
 * sequence started, how fast it runs, whether it is paused — and every view
 * (its panel, the facade's `epicycles` widget) works out the current angle from
 * it on each animation frame, so all of them show the same moment and nothing
 * travels through the pipeline per frame.
 */

import { AppInstance, ServiceClass } from "hkp-frontend/src/types";
import ServiceBase from "./ServiceBase";
import EpicyclesUI from "./EpicyclesUI";
import { lapOutcome } from "./epicycles/clock";
import type { SeriesPiece, SeriesSet } from "./epicycles/fourier";

const serviceId = "hookup.to/service/epicycles";
const serviceName = "Epicycles";

const TWO_PI = Math.PI * 2;

export type EpicyclesState = {
  playing: boolean;
  // Multiplies the lap rate.
  speed: number;
  // Seconds one lap takes at speed 1.
  cycleSeconds: number;
  // Circles drawn per piece; 0 lets each piece say how many it needs.
  circles: number;
  showOriginal: boolean;
  showEpicycles: boolean;
  // Lifts the pen over the bridges between letters.
  penLift: boolean;
  // Starts over after the last piece instead of tracing it on.
  loop: boolean;
};

/** What a view needs to draw one frame. */
export type EpicyclesFrame = {
  series: SeriesSet | null;
  // Grows by 2π per lap; see epicycles/clock.
  phase: number;
  state: EpicyclesState;
  // Changes whenever what is drawn changes shape, so views can cache.
  version: number;
};

type Flag = "playing" | "showOriginal" | "showEpicycles" | "penLift" | "loop";

// Every on/off setting also takes "toggle", so one facade button can flip it.
type Configure = Partial<Omit<EpicyclesState, Flag>> & {
  [K in Flag]?: boolean | "toggle";
} & {
  restart?: boolean;
};

const NUMERIC: Array<keyof EpicyclesState> = ["speed", "cycleSeconds", "circles"];
const FLAGS: Array<keyof EpicyclesState> = ["showOriginal", "showEpicycles", "penLift", "loop"];

function isSeriesPiece(value: unknown): value is SeriesPiece {
  const v = value as SeriesPiece;
  return !!v && Array.isArray(v.dc) && Array.isArray(v.terms);
}

export function seriesFrom(input: unknown): SeriesSet | null {
  if (!input || typeof input !== "object") {
    return null;
  }
  const obj = input as Partial<SeriesSet>;
  if (Array.isArray(obj.pieces)) {
    const pieces = obj.pieces.filter(isSeriesPiece);
    if (pieces.length === 0) {
      return null;
    }
    return { bounds: obj.bounds ?? boundsFromSeries(pieces), pieces };
  }
  if (isSeriesPiece(input)) {
    return { bounds: boundsFromSeries([input]), pieces: [input] };
  }
  return null;
}

// Without bounds from upstream, the circles' reach is a safe frame.
function boundsFromSeries(pieces: SeriesPiece[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pieces) {
    const reach = p.terms.reduce((acc, t) => acc + t.amp, 0) * 0.6;
    minX = Math.min(minX, p.dc[0] - reach);
    maxX = Math.max(maxX, p.dc[0] + reach);
    minY = Math.min(minY, p.dc[1] - reach);
    maxY = Math.max(maxY, p.dc[1] + reach);
  }
  return { minX, minY, maxX, maxY };
}

export class Epicycles extends ServiceBase<EpicyclesState> {
  // The clock source, replaceable in tests.
  now: () => number = () => performance.now();

  private series: SeriesSet | null = null;
  private drawVersion = 0;
  private anchorTime = 0;
  private anchorPhase = 0;
  // Lap boundaries already reported downstream.
  private reportedLaps = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(app: AppInstance, board: string, descriptor: ServiceClass, id: string) {
    super(app, board, descriptor, id, {
      playing: true,
      speed: 1,
      cycleSeconds: 11,
      circles: 0,
      showOriginal: true,
      showEpicycles: true,
      penLift: true,
      loop: false,
    });
    this.anchorTime = this.now();
  }

  private rate() {
    return (TWO_PI * this.state.speed) / Math.max(0.1, this.state.cycleSeconds);
  }

  phase(): number {
    if (!this.state.playing) {
      return this.anchorPhase;
    }
    return this.anchorPhase + ((this.now() - this.anchorTime) / 1000) * this.rate();
  }

  // Fixes the current angle as the new starting point, before anything that
  // changes how fast it moves.
  private reanchor() {
    this.anchorPhase = this.phase();
    this.anchorTime = this.now();
  }

  private restart() {
    this.anchorPhase = 0;
    this.anchorTime = this.now();
    this.reportedLaps = 0;
  }

  frame(): EpicyclesFrame {
    return {
      series: this.series,
      phase: this.phase(),
      state: this.state,
      version: this.drawVersion,
    };
  }

  configure(config: Configure) {
    if (!config) {
      return;
    }
    const changed: Partial<EpicyclesState> = {};

    if (config.playing !== undefined) {
      const playing =
        config.playing === "toggle" ? !this.state.playing : !!config.playing;
      if (playing !== this.state.playing) {
        this.reanchor();
        this.state.playing = playing;
        changed.playing = playing;
      }
    }
    for (const key of NUMERIC) {
      const raw = config[key as keyof Configure];
      if (raw === undefined) {
        continue;
      }
      const value = Number(raw);
      if (!Number.isFinite(value)) {
        continue;
      }
      const clamped =
        key === "circles" ? Math.max(0, Math.round(value)) : Math.max(0.01, value);
      if (clamped !== this.state[key]) {
        if (key !== "circles") {
          this.reanchor();
        } else {
          this.drawVersion++;
        }
        (this.state as Record<string, unknown>)[key] = clamped;
        (changed as Record<string, unknown>)[key] = clamped;
      }
    }
    for (const key of FLAGS) {
      const raw = config[key as keyof Configure];
      if (raw === undefined) {
        continue;
      }
      const value = raw === "toggle" ? !this.state[key] : !!raw;
      if (value !== this.state[key]) {
        (this.state as Record<string, unknown>)[key] = value;
        (changed as Record<string, unknown>)[key] = value;
        this.drawVersion++;
      }
    }
    if (config.restart) {
      this.restart();
    }

    if (Object.keys(changed).length > 0) {
      this.app.notify(this, changed);
    }
    this.scheduleLap();
  }

  process(input: unknown): null {
    const series = seriesFrom(input);
    if (!series) {
      return null;
    }
    this.series = series;
    this.drawVersion++;
    this.restart();
    if (!this.state.playing) {
      this.state.playing = true;
    }
    this.app.notify(this, {
      playing: true,
      pieces: series.pieces.map((p) => p.label ?? ""),
    });
    this.scheduleLap();
    // What follows hears from this service as laps complete, not now.
    return null;
  }

  private scheduleLap() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const count = this.series?.pieces.length ?? 0;
    if (!this.state.playing || count === 0) {
      return;
    }
    if (!lapOutcome(this.reportedLaps + 1, count, this.state.loop)) {
      return;
    }
    const remaining = (this.reportedLaps + 1) * TWO_PI - this.phase();
    const delay = Math.max(0, (remaining / this.rate()) * 1000);
    this.timer = setTimeout(() => this.reportLaps(), delay + 1);
  }

  /** Reports every lap boundary the angle has passed since the last report. */
  reportLaps() {
    const series = this.series;
    if (!series) {
      return;
    }
    const count = series.pieces.length;
    const phase = this.phase();
    while ((this.reportedLaps + 1) * TWO_PI <= phase) {
      const boundary = this.reportedLaps + 1;
      const outcome = lapOutcome(boundary, count, this.state.loop);
      if (!outcome) {
        break;
      }
      this.reportedLaps = boundary;
      this.app.next(this, {
        event: "lap",
        piece: outcome.piece,
        label: series.pieces[outcome.piece].label ?? "",
        lap: boundary,
      });
      if (outcome.complete) {
        this.app.next(this, {
          event: "complete",
          labels: series.pieces.map((p) => p.label ?? ""),
        });
      }
    }
    this.scheduleLap();
  }

  destroy() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}

export default {
  serviceName,
  serviceId,
  create: (app: AppInstance, board: string, descriptor: ServiceClass, id: string) =>
    new Epicycles(app, board, descriptor, id),
  createUI: EpicyclesUI,
};
