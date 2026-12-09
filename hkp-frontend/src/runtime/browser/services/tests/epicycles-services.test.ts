/**
 * Text Path → Fourier Series → Epicycles: the maths, the layout of a sentence
 * into words, and the clock that plays one word per lap.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TextPathDescriptor, { TextPath } from "../TextPath";
import FourierSeriesDescriptor, { FourierSeries, piecesOf } from "../FourierSeries";
import EpicyclesDescriptor, { Epicycles, seriesFrom } from "../Epicycles";
import {
  Point,
  complexDFT,
  evaluateSeries,
  circlesFor,
  energyRatio,
  formatEnergy,
  formatShapeError,
  resampleClosed,
  shapeError,
} from "../epicycles/fourier";
import { lapOutcome, positionAt } from "../epicycles/clock";
import {
  Raster,
  handwritingWord,
  layoutText,
  outlineWord,
  traceOutlines,
} from "../epicycles/textPath";
import { curveMask } from "../epicycles/epicycleDraw";
import {
  DEFAULT_BACKGROUND,
  DEFAULT_INK,
  inkFor,
  normalizeHex,
  schemeFor,
} from "../epicycles/colors";

const TWO_PI = Math.PI * 2;

function mockApp() {
  return { notify: vi.fn(), next: vi.fn(), sendAction: vi.fn() } as any;
}

function square(n: number): Point[] {
  const pts: Point[] = [];
  for (let i = 0; i < n; i++) {
    const side = Math.floor((i / n) * 4);
    const u = ((i / n) * 4) % 1;
    pts.push(
      side === 0 ? [u, 0] : side === 1 ? [1, u] : side === 2 ? [1 - u, 1] : [0, 1 - u],
    );
  }
  return pts;
}

describe("fourier", () => {
  it("reproduces every sample with all circles", () => {
    const pts = square(40);
    const { dc, terms, energy } = complexDFT(pts);
    expect(terms).toHaveLength(39);
    for (let n = 0; n < pts.length; n++) {
      const [x, y] = evaluateSeries(dc, terms, (n / pts.length) * TWO_PI, terms.length);
      expect(x).toBeCloseTo(pts[n][0], 6);
      expect(y).toBeCloseTo(pts[n][1], 6);
    }
    expect(energyRatio(terms, energy, terms.length)).toBeCloseTo(1, 9);
  });

  it("sorts circles largest first", () => {
    const { terms } = complexDFT(square(32));
    for (let i = 1; i < terms.length; i++) {
      expect(terms[i - 1].amp).toBeGreaterThanOrEqual(terms[i].amp);
    }
  });

  it("shows energy with the decimals it needs, never rounding up to 100%", () => {
    expect(formatEnergy(0.5908)).toBe("59.0%");
    expect(formatEnergy(0.99206)).toBe("99.20%");
    expect(formatEnergy(0.99998)).toBe("99.998%");
    expect(formatEnergy(0.9999999)).toBe("99.999%");
    expect(formatEnergy(1)).toBe("100%");
  });

  it("measures the shape error as the RMS distance relative to the shape's size", () => {
    // Every circle but one: the error is that circle's share of the spread.
    const pts = square(40);
    const { dc, terms, energy } = complexDFT(pts);
    const kept = 10;
    let squared = 0;
    for (let n = 0; n < pts.length; n++) {
      const [x, y] = evaluateSeries(dc, terms, (n / pts.length) * TWO_PI, kept);
      squared += (x - pts[n][0]) ** 2 + (y - pts[n][1]) ** 2;
    }
    const rmsError = Math.sqrt(squared / pts.length);
    const rmsSpread = Math.sqrt(energy);
    expect(shapeError(energyRatio(terms, energy, kept))).toBeCloseTo(rmsError / rmsSpread, 9);

    expect(formatShapeError(0.6398)).toBe("64.0%");
    expect(formatShapeError(0.0099)).toBe("1.0%");
    expect(formatShapeError(0.00046)).toBe("0.05%");
    expect(formatShapeError(0)).toBe("0%");
  });

  it("resamples evenly and carries the pen state of each segment", () => {
    const pts: Point[] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    const { points, penDown } = resampleClosed(pts, 8, [true, false, true, true]);
    expect(points).toHaveLength(8);
    expect(points[2]).toEqual([1, 0]);
    expect(penDown).toEqual([true, true, true, false, false, true, true, true]);
  });
});

describe("clock", () => {
  it("gives each piece one lap, then keeps tracing the last", () => {
    expect(positionAt(0.5, 3, false)).toMatchObject({ lap: 0, piece: 0, firstLap: true });
    expect(positionAt(TWO_PI * 2 + 1, 3, false)).toMatchObject({ piece: 2, firstLap: true });
    expect(positionAt(TWO_PI * 5 + 1, 3, false)).toMatchObject({ piece: 2, firstLap: false });
  });

  it("starts over when looping", () => {
    expect(positionAt(TWO_PI * 4 + 1, 3, true)).toMatchObject({ piece: 1, firstLap: true });
  });

  it("says which piece a lap finished and when the sequence is complete", () => {
    expect(lapOutcome(1, 2, false)).toEqual({ piece: 0, complete: false });
    expect(lapOutcome(2, 2, false)).toEqual({ piece: 1, complete: true });
    expect(lapOutcome(3, 2, false)).toBeNull();
    expect(lapOutcome(4, 2, true)).toEqual({ piece: 1, complete: true });
  });
});

describe("handwriting", () => {
  it("writes a word as one closed loop of an even number of samples", () => {
    const shaped = handwritingWord("ready", true)!;
    expect(shaped).not.toBeNull();
    const { points, penDown } = shaped.piece;
    expect(points.length % 2).toBe(0);
    expect(points.length).toBeGreaterThanOrEqual(180);
    expect(penDown!.every(Boolean)).toBe(true);
    expect(shaped.advance).toBeGreaterThan(4);
  });

  it("lifts the pen over the flourish when it is not wanted", () => {
    const { penDown } = handwritingWord("ready", false)!.piece;
    expect(penDown!.some((d) => !d)).toBe(true);
    expect(penDown![0]).toBe(true);
  });

  it("gives null for a word with nothing it can write", () => {
    expect(handwritingWord("☃☃", true)).toBeNull();
  });
});

describe("layout", () => {
  const options = {
    mode: "handwriting" as const,
    font: "serif" as const,
    words: true,
    wrap: 0,
    flourish: true,
  };

  it("puts one piece per word, left to right on a line", () => {
    const set = layoutText("ready set go", options)!;
    expect(set.pieces.map((p) => p.label)).toEqual(["ready", "set", "go"]);
    const left = (i: number) => Math.min(...set.pieces[i].points.map((p) => p[0]));
    expect(left(1)).toBeGreaterThan(left(0));
    expect(left(2)).toBeGreaterThan(left(1));
  });

  it("wraps onto a new line past the line width", () => {
    const set = layoutText("ready set go", { ...options, wrap: 7 })!;
    const top = (i: number) => Math.min(...set.pieces[i].points.map((p) => p[1]));
    expect(top(2)).toBeGreaterThan(top(0) + 2);
  });

  it("keeps the whole text as one piece when not split into words", () => {
    const set = layoutText("ready set", { ...options, words: false })!;
    expect(set.pieces).toHaveLength(1);
  });

  it("leaves out words that cannot be drawn", () => {
    const set = layoutText("ready ☃ go", options)!;
    expect(set.pieces.map((p) => p.label)).toEqual(["ready", "go"]);
  });
});

describe("outline", () => {
  function raster(blobs: Array<[number, number, number, number]>): Raster {
    const width = 80;
    const height = 40;
    const mask = new Uint8Array(width * height);
    for (const [x0, y0, x1, y1] of blobs) {
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          mask[y * width + x] = 1;
        }
      }
    }
    return { mask, width, height, scale: 10, originX: 0, baselineY: 30, advance: 8 };
  }

  it("traces each separate shape as its own loop, left to right", () => {
    const loops = traceOutlines(raster([[45, 5, 70, 30], [5, 5, 30, 30]]).mask, 80, 40);
    expect(loops).toHaveLength(2);
    expect(loops[0].minX).toBeLessThan(loops[1].minX);
  });

  it("joins outlines with pen-up bridges but closes each one inked", () => {
    const { piece } = outlineWord("ii", raster([[5, 5, 30, 30], [45, 5, 70, 30]]))!;
    const lifted = piece.penDown!.filter((d) => !d).length;
    // Five per bridge; an odd total is padded with one more.
    expect(lifted).toBeGreaterThanOrEqual(10);
    expect(lifted).toBeLessThanOrEqual(11);
    expect(piece.reference).toHaveLength(2);
    expect(piece.points.length % 2).toBe(0);
  });
});

describe("Text Path service", () => {
  it("has its descriptor", () => {
    expect(TextPathDescriptor.serviceId).toBe("hookup.to/service/text-path");
  });

  it("writes a sentence as one piece per word", () => {
    const svc = new TextPath(mockApp(), "b", {} as any, "tp");
    const out = svc.process("hello world")!;
    expect(out.pieces.map((p) => p.label)).toEqual(["hello", "world"]);
    expect(svc.process({ text: "go" })!.pieces).toHaveLength(1);
    expect(svc.process(undefined)).toBeNull();
  });

  it("redraws the last text when its style changes, but not on restore", () => {
    const app = mockApp();
    const svc = new TextPath(app, "b", {} as any, "tp");
    svc.configure({ flourish: false, text: "saved" });
    expect(app.next).not.toHaveBeenCalled();

    svc.process("ready");
    svc.configure({ flourish: true });
    expect(app.next).toHaveBeenCalledOnce();
    expect(app.next.mock.calls[0][1].pieces[0].label).toBe("ready");
  });
});

describe("Fourier Series service", () => {
  it("has its descriptor", () => {
    expect(FourierSeriesDescriptor.serviceId).toBe("hookup.to/service/fourier-series");
  });

  it("turns every piece into circles and keeps what else it carries", () => {
    const svc = new FourierSeries(mockApp(), "b", {} as any, "fs");
    const paths = layoutText("hi you", {
      mode: "handwriting",
      font: "serif",
      words: true,
      wrap: 0,
      flourish: true,
    })!;
    const out = svc.process(paths)!;
    expect(out.pieces).toHaveLength(2);
    expect(out.pieces[0].label).toBe("hi");
    expect(out.pieces[0].terms).toHaveLength(paths.pieces[0].points.length - 1);
    expect(out.pieces[0].reference).toEqual(paths.pieces[0].reference);
    expect(out.bounds).toEqual(paths.bounds);
    expect((out.pieces[0] as any).points).toBeUndefined();
  });

  it("takes a bare list of { x, y } points and resamples it", () => {
    const svc = new FourierSeries(mockApp(), "b", {} as any, "fs");
    svc.configure({ samples: 64 });
    const out = svc.process(square(10).map(([x, y]) => ({ x, y })))!;
    expect(out.pieces[0].terms).toHaveLength(63);
  });

  it("reads a single path", () => {
    expect(piecesOf({ points: [[0, 0], [1, 1]], penDown: [1, 0] })).toEqual([
      { points: [[0, 0], [1, 1]], penDown: [true, false] },
    ]);
    expect(piecesOf("nope")).toBeNull();
  });
});

describe("Epicycles service", () => {
  let clock = 0;
  const lap = 11000; // ms at speed 1

  beforeEach(() => {
    vi.useFakeTimers();
    clock = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function create(config: Record<string, unknown> = {}) {
    const app = mockApp();
    const svc = new Epicycles(app, "b", {} as any, "ep");
    svc.now = () => clock;
    svc.configure(config);
    return { svc, app };
  }

  function advance(ms: number) {
    clock += ms;
    vi.advanceTimersByTime(ms);
  }

  function words(...labels: string[]) {
    const svc = new FourierSeries(mockApp(), "b", {} as any, "fs");
    return svc.process(
      layoutText(labels.join(" "), {
        mode: "handwriting",
        font: "serif",
        words: true,
        wrap: 0,
        flourish: true,
      }),
    );
  }

  it("has its descriptor", () => {
    expect(EpicyclesDescriptor.serviceId).toBe("hookup.to/service/epicycles");
  });

  it("passes nothing on when it receives, and reports each lap as it ends", () => {
    const { svc, app } = create();
    expect(svc.process(words("one", "two"))).toBeNull();
    expect(app.next).not.toHaveBeenCalled();

    advance(lap + 5);
    expect(app.next).toHaveBeenCalledTimes(1);
    expect(app.next.mock.calls[0][1]).toEqual({ event: "lap", piece: 0, label: "one", lap: 1 });

    advance(lap);
    expect(app.next.mock.calls.map((c: any) => c[1].event)).toEqual(["lap", "lap", "complete"]);
    expect(app.next.mock.calls[2][1]).toEqual({ event: "complete", labels: ["one", "two"] });

    advance(lap * 3);
    expect(app.next).toHaveBeenCalledTimes(3);
  });

  it("keeps going when looping", () => {
    const { svc, app } = create({ loop: true });
    svc.process(words("one"));
    advance(lap * 3 + 5);
    expect(app.next.mock.calls.filter((c: any) => c[1].event === "complete")).toHaveLength(3);
  });

  it("holds still while paused and resumes where it was", () => {
    const { svc, app } = create();
    svc.process(words("one"));
    advance(lap / 2);
    svc.configure({ playing: "toggle" });
    const held = svc.phase();
    advance(lap * 4);
    expect(svc.phase()).toBeCloseTo(held, 9);
    expect(app.next).not.toHaveBeenCalled();

    svc.configure({ playing: true });
    advance(lap / 2 + 5);
    expect(app.next).toHaveBeenCalled();
  });

  it("runs faster with speed and starts over on restart", () => {
    const { svc } = create();
    svc.process(words("one"));
    advance(1000);
    svc.configure({ speed: 2 });
    advance(1000);
    expect(svc.phase()).toBeCloseTo((TWO_PI * 3000) / lap, 6);
    svc.configure({ restart: true });
    expect(svc.phase()).toBe(0);
  });

  it("takes a background and an ink colour, refusing what is not one", () => {
    const { svc, app } = create();
    expect(svc.state.background).toBe(DEFAULT_BACKGROUND);
    svc.configure({ background: "#FFF", ink: "#1f2937" });
    expect(svc.state).toMatchObject({ background: "#ffffff", ink: "#1f2937" });
    expect(app.notify).toHaveBeenCalledWith(svc, { background: "#ffffff", ink: "#1f2937" });

    svc.configure({ ink: "blue" });
    expect(svc.state.ink).toBe("#1f2937");
    expect(app.sendAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "notification" }),
    );
  });

  it("flips an on/off setting on toggle", () => {
    const { svc, app } = create();
    svc.configure({ showOriginal: "toggle" });
    expect(svc.frame().state.showOriginal).toBe(false);
    expect(app.notify).toHaveBeenLastCalledWith(svc, { showOriginal: false });
  });

  it("hands its views the words, the angle and the settings", () => {
    const { svc } = create({ circles: 50 });
    const before = svc.frame().version;
    svc.process(words("one"));
    const frame = svc.frame();
    expect(frame.series?.pieces).toHaveLength(1);
    expect(frame.state.circles).toBe(50);
    expect(frame.version).toBeGreaterThan(before);
  });

  it("says which word is drawn and how much of it its circles keep", async () => {
    const { svc, app } = create({ circles: 12 });
    svc.process(words("one", "two"));
    const first = svc.state.reconstruction!;
    expect(first).toMatchObject({ word: "one", piece: 0, words: 2, circles: 12 });
    expect(first.energy).toBeGreaterThan(0.5);
    expect(first.energy).toBeLessThan(1);
    expect(first.percent).toBe(formatEnergy(first.energy));
    expect(first.shapeError).toBeCloseTo(Math.sqrt(1 - first.energy), 12);
    expect(first.shapeErrorPercent).toBe(formatShapeError(first.shapeError));
    expect(app.notify).toHaveBeenCalledWith(svc, { reconstruction: first });

    svc.configure({ circles: 1000 });
    expect(svc.state.reconstruction).toMatchObject({
      word: "one",
      energy: 1,
      percent: "100%",
      shapeErrorPercent: "0%",
    });

    advance(lap + 5);
    expect(svc.state.reconstruction).toMatchObject({ word: "two", piece: 1 });

    const saved = await svc.getConfiguration();
    expect(saved).not.toHaveProperty("reconstruction");
    expect(saved).toMatchObject({ circles: 1000, bypass: false });
  });

  it("ignores what is not a Fourier series", () => {
    const { svc } = create();
    expect(seriesFrom({ hello: 1 })).toBeNull();
    expect(svc.process("text")).toBeNull();
    expect(svc.frame().series).toBeNull();
  });
});

describe("colours", () => {
  it("reads #rgb and #rrggbb, and nothing else", () => {
    expect(normalizeHex("#ABC")).toBe("#aabbcc");
    expect(normalizeHex(" #07090F ")).toBe("#07090f");
    expect(normalizeHex("red")).toBeNull();
    expect(normalizeHex("#12345")).toBeNull();
  });

  it("gives back the prototype's colours for the defaults", () => {
    expect(schemeFor(DEFAULT_BACKGROUND).centre).toBe("#11182b");
    const ink = inkFor(DEFAULT_INK);
    expect(ink.trace).toBe("#ffd166");
    expect(ink.at(0.68)).toBe("rgba(246, 185, 76, 0.68)");
  });

  it("tints from any ink, lighter for the trace and the tip", () => {
    const ink = inkFor("#ff0000");
    expect(ink.at(0.5)).toBe("rgba(255, 0, 0, 0.5)");
    expect(ink.trace).toBe("rgb(255, 64, 64)");
    expect(ink.tip).toBe("rgb(255, 230, 230)");
  });

  it("darkens the grid, the original and the text on a light background", () => {
    const light = schemeFor("#ffffff");
    const dark = schemeFor("#101010");
    expect(light.text).not.toBe(dark.text);
    expect(light.original).toMatch(/^rgba\(40, 56, 90/);
    expect(dark.edge).toBe("rgb(16, 16, 16)");
    expect(light.ccwRing).not.toBe(dark.ccwRing);
    expect(schemeFor(DEFAULT_BACKGROUND).ccwRing).toBe("94, 208, 255");
  });
});

describe("drawing helpers", () => {
  it("uses the setting, else the piece's suggestion, within the circles there are", () => {
    const piece = { dc: [0, 0], terms: new Array(200).fill({ freq: 1, amp: 1, phase: 0 }), energy: 1 } as any;
    expect(circlesFor(piece, 50)).toBe(50);
    expect(circlesFor(piece, 500)).toBe(200);
    expect(circlesFor({ ...piece, circles: 80 }, 0)).toBe(80);
    expect(circlesFor(piece, 0)).toBe(100);
  });

  it("inks only where both neighbouring samples are inked", () => {
    expect(curveMask([true, true, true, true], 8)).toBeNull();
    expect(curveMask([true, false, true, true], 8)).toEqual([
      false, false, false, false, true, true, true, true,
    ]);
  });
});
