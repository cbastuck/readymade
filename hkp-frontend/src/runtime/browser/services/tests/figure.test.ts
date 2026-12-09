/**
 * Figure → Fourier Series → Epicycles as a flipbook: the figures' frames, the
 * service that emits them, and Epicycles playing one frame per lap.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import FigureDescriptor, { Figure, figurePaths, isFigure } from "../Figure";
import { FourierSeries } from "../FourierSeries";
import { Epicycles } from "../Epicycles";
import { FIGURE_NAMES, MAX_FRAMES, MIN_FRAMES } from "../figure-names";
import { figureFrame } from "../epicycles/figures";
import type { SeriesSet } from "../epicycles/fourier";

function mockApp() {
  return { notify: vi.fn(), next: vi.fn(), sendAction: vi.fn() } as any;
}

function distance(a: [number, number], b: [number, number]) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

describe("figures", () => {
  it.each(FIGURE_NAMES)("%s: every frame is one closed line of finite points", (name) => {
    for (const u of [0, 0.13, 0.5, 0.91]) {
      const pts = figureFrame(name, u);
      expect(pts.length).toBeGreaterThan(100);
      expect(pts.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y))).toBe(true);
      expect(distance(pts[0], pts[pts.length - 1])).toBeLessThan(1e-9);
    }
  });

  it.each(FIGURE_NAMES)("%s: moves from frame to frame and loops back to the start", (name) => {
    const a = figureFrame(name, 0);
    const b = figureFrame(name, 0.25);
    const c = figureFrame(name, 1);
    expect(c).toEqual(a);
    const moved =
      a.length !== b.length || a.some((p, i) => distance(p, b[i]) > 1e-3);
    expect(moved).toBe(true);
  });

  it("stays within the shared frame about [-1, 1]", () => {
    for (const name of FIGURE_NAMES) {
      const { bounds } = figurePaths(name, 16);
      expect(bounds!.minX).toBeGreaterThan(-1.1);
      expect(bounds!.maxX).toBeLessThan(1.1);
      expect(bounds!.minY).toBeGreaterThan(-1.1);
      expect(bounds!.maxY).toBeLessThan(1.1);
    }
  });

  it("cuts a figure into evenly sampled frames sharing one frame of reference", () => {
    const set = figurePaths("stickman", 8);
    expect(set.pieces).toHaveLength(8);
    for (const piece of set.pieces) {
      expect(piece.points).toHaveLength(256);
      expect(piece.label).toBe("Stickman in the park");
      expect(piece.circles).toBe(72);
      expect(piece.reference?.[0].closed).toBe(true);
    }
    // The bounds hold every frame, so the ground stays put between them.
    const { minX, maxX, minY, maxY } = set.bounds!;
    for (const piece of set.pieces) {
      for (const [x, y] of piece.reference![0].points) {
        expect(x).toBeGreaterThanOrEqual(minX);
        expect(x).toBeLessThanOrEqual(maxX);
        expect(y).toBeGreaterThanOrEqual(minY);
        expect(y).toBeLessThanOrEqual(maxY);
      }
    }
  });
});

describe("Figure service", () => {
  function create() {
    const app = mockApp();
    return { svc: new Figure(app, "b", {} as any, "fig"), app };
  }

  it("has its descriptor", () => {
    expect(FigureDescriptor.serviceId).toBe("hookup.to/service/figure");
    expect(isFigure("car")).toBe(true);
    expect(isFigure("dog")).toBe(false);
  });

  it("draws the figure on any input", () => {
    const { svc } = create();
    const out = svc.process(undefined);
    expect(out.pieces).toHaveLength(16);
    expect(out.pieces[0].label).toBe("Stickman in the park");
  });

  it("switches to a figure named in the input", () => {
    const { svc, app } = create();
    const out = svc.process(" Car ");
    expect(svc.state.figure).toBe("car");
    expect(out.pieces[0].label).toBe("Bouncy car");
    expect(app.notify).toHaveBeenCalledWith(svc, { figure: "car" });
  });

  it("redraws on a change once it has drawn, but not on restore", () => {
    const { svc, app } = create();
    svc.configure({ figure: "oldman", frames: 8 });
    expect(app.next).not.toHaveBeenCalled();
    expect(app.notify).toHaveBeenCalledWith(svc, { figure: "oldman", frames: 8 });

    svc.process(undefined);
    svc.configure({ figure: "car" });
    expect(app.next).toHaveBeenCalledTimes(1);
    const [, out] = app.next.mock.calls[0];
    expect(out.pieces).toHaveLength(8);
    expect(out.pieces[0].label).toBe("Bouncy car");

    // Nothing changed, nothing sent.
    svc.configure({ figure: "car" });
    expect(app.next).toHaveBeenCalledTimes(1);
  });

  it("keeps the frame count within bounds and refuses unknown figures", () => {
    const { svc } = create();
    svc.configure({ frames: 1000 });
    expect(svc.state.frames).toBe(MAX_FRAMES);
    svc.configure({ frames: 0 });
    expect(svc.state.frames).toBe(MIN_FRAMES);

    const notify = vi.spyOn(svc, "pushErrorNotification").mockImplementation(() => {});
    svc.configure({ figure: "dog" as any });
    expect(svc.state.figure).toBe("stickman");
    expect(notify).toHaveBeenCalled();
  });
});

describe("Epicycles as a flipbook", () => {
  let clock = 0;
  const lap = 500;

  beforeEach(() => {
    vi.useFakeTimers();
    clock = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function play() {
    const series = new FourierSeries(mockApp(), "b", {} as any, "fs").process(
      figurePaths("stickman", 4),
    ) as SeriesSet;
    const app = mockApp();
    const svc = new Epicycles(app, "b", {} as any, "ep");
    svc.now = () => clock;
    svc.configure({ flipbook: true, loop: true, cycleSeconds: lap / 1000 });
    svc.process(series);
    return { svc, app, series };
  }

  it("takes flipbook like any on/off setting, toggle included", () => {
    const { svc, app } = play();
    expect(svc.frame().state.flipbook).toBe(true);
    svc.configure({ flipbook: "toggle" });
    expect(svc.frame().state.flipbook).toBe(false);
    expect(app.notify).toHaveBeenLastCalledWith(svc, { flipbook: false });
  });

  it("keeps the circles every frame carries and plays one frame per lap, round and round", () => {
    const { svc, app, series } = play();
    expect(series.pieces).toHaveLength(4);
    expect(series.pieces[0].circles).toBe(72);
    expect(series.pieces[0].terms).toHaveLength(255);

    for (let i = 0; i < 6; i++) {
      clock += lap;
      vi.advanceTimersByTime(lap);
    }
    const laps = app.next.mock.calls.map(([, e]: any) => e).filter((e: any) => e.event === "lap");
    expect(laps.map((e: any) => e.piece)).toEqual([0, 1, 2, 3, 0, 1]);
    expect(svc.state.reconstruction).toMatchObject({ piece: 2, circles: 72 });
  });

  it("is saved with the board", async () => {
    const { svc } = play();
    expect(await svc.getConfiguration()).toMatchObject({ flipbook: true, loop: true });
  });
});
