/**
 * Text Path's other input: a picture, cut into ink and paper at a threshold,
 * its outlines traced and joined into one path for the circles to draw.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  Picture,
  maskOf,
  nearestOrder,
  otsu,
  pictureOf,
  toneOf,
  tracePicture,
} from "../epicycles/imagePath";

const decoded = vi.hoisted(() => ({ picture: null as Picture | null }));

vi.mock("../epicycles/imagePath", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../epicycles/imagePath")>();
  return {
    ...actual,
    // jsdom decodes no images; the tracing after it is what is under test.
    decodePicture: vi.fn(async (_source: unknown, label: string) =>
      decoded.picture ? { ...decoded.picture, label } : null,
    ),
  };
});

import { TextPath } from "../TextPath";

function mockApp() {
  return { notify: vi.fn(), next: vi.fn(), sendAction: vi.fn() } as any;
}

/** A white picture with dark rectangles [x0, y0, x1, y1) on it. */
function picture(
  rects: Array<[number, number, number, number]>,
  { width = 80, height = 40, ink = 20, paper = 235 } = {},
): Picture {
  const tone = new Uint8Array(width * height).fill(paper);
  for (const [x0, y0, x1, y1] of rects) {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        tone[y * width + x] = ink;
      }
    }
  }
  return { tone, width, height, label: "shapes" };
}

const TWO_SQUARES: Array<[number, number, number, number]> = [
  [5, 5, 30, 30],
  [50, 10, 62, 22],
];

describe("reading a picture", () => {
  it("finds the picture in what came in, and what to call it", () => {
    const file = new File([new Uint8Array(4)], "cat.png", { type: "image/png" });
    expect(pictureOf(file)).toEqual({ source: file, label: "cat" });
    const blob = new Blob([new Uint8Array(4)], { type: "image/jpeg" });
    expect(pictureOf({ image: blob })).toEqual({ source: blob, label: "picture" });
    expect(pictureOf({ file })?.label).toBe("cat");
    expect(pictureOf(new Blob(["x"], { type: "text/plain" }))).toBeNull();
    expect(pictureOf("text")).toBeNull();
    expect(pictureOf({ text: "hi" })).toBeNull();
  });

  it("reads an opaque picture by its brightness", () => {
    // Three black pixels, then three white ones.
    const black = [0, 0, 0, 255];
    const white = [255, 255, 255, 255];
    const tone = toneOf([...black, ...black, ...black, ...white, ...white, ...white], 6, 1);
    expect(tone[0]).toBe(0);
    expect(tone[5]).toBe(255);
  });

  it("reads a picture with a transparent background by its shape", () => {
    // A white mark on nothing: opaque is ink, whatever its colour.
    const width = 10;
    const rgba: number[] = [];
    for (let i = 0; i < width * width; i++) {
      const inside = i % width >= 3 && i % width < 7 && Math.floor(i / width) >= 3 && Math.floor(i / width) < 7;
      rgba.push(255, 255, 255, inside ? 255 : 0);
    }
    const tone = toneOf(rgba, width, width);
    expect(tone[5 * width + 5]).toBeLessThan(64);
    expect(tone[0]).toBeGreaterThan(192);
  });

  it("splits ink from paper between the two", () => {
    const { tone } = picture(TWO_SQUARES);
    const cut = otsu(tone);
    expect(cut).toBeGreaterThanOrEqual(20);
    expect(cut).toBeLessThan(235);
  });
});

describe("ink and paper", () => {
  it("takes as paper whatever the border is", () => {
    const dark = maskOf(picture(TWO_SQUARES), { threshold: 0, ink: "auto" });
    expect(dark[0]).toBe(0);
    expect(dark[10 * 80 + 10]).toBe(1);

    // The same shapes, light on dark.
    const inverted = maskOf(picture(TWO_SQUARES, { ink: 235, paper: 20 }), {
      threshold: 0,
      ink: "auto",
    });
    expect(inverted[0]).toBe(0);
    expect(inverted[10 * 80 + 10]).toBe(1);
  });

  it("draws the light side when asked to", () => {
    const mask = maskOf(picture(TWO_SQUARES), { threshold: 0, ink: "light" });
    expect(mask[0]).toBe(1);
    expect(mask[10 * 80 + 10]).toBe(0);
  });

  it("cuts where the threshold says", () => {
    // Paper at 235 is ~92% white: a cut above it makes everything ink.
    const mask = maskOf(picture(TWO_SQUARES), { threshold: 95, ink: "dark" });
    expect(mask.every((v) => v === 1)).toBe(true);
  });
});

describe("tracing a picture", () => {
  it("writes every outline as one piece, joined by pen-up bridges", () => {
    const out = tracePicture(picture(TWO_SQUARES), { threshold: 0, ink: "auto", detail: 24 })!;
    expect(out.pieces).toHaveLength(1);
    const [piece] = out.pieces;
    expect(piece.label).toBe("shapes");
    expect(piece.reference).toHaveLength(2);
    expect(piece.penDown!.some((d) => !d)).toBe(true);
    expect(piece.points.length % 2).toBe(0);
    expect(piece.circles).toBeLessThan(piece.points.length);
  });

  it("keeps the longest outlines when asked for fewer", () => {
    const out = tracePicture(picture(TWO_SQUARES), { threshold: 0, ink: "auto", detail: 1 })!;
    const [ref] = out.pieces[0].reference!;
    expect(out.pieces[0].reference).toHaveLength(1);
    expect(out.pieces[0].penDown!.every((d) => d)).toBe(true);
    // The big square, 25 px across, in a frame whose longest side is 10.
    const xs = ref.points.map((p) => p[0]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(2.5);
  });

  it("gives null for a picture with nothing on it", () => {
    expect(tracePicture(picture([]), { threshold: 50, ink: "dark", detail: 24 })).toBeNull();
  });

  it("starts with the longest outline and goes to the nearest next", () => {
    const ring = (cx: number, r: number) => ({
      perim: 2 * Math.PI * r,
      pts: Array.from({ length: 16 }, (_, i): [number, number] => [
        cx + r * Math.cos((i / 16) * 2 * Math.PI),
        r * Math.sin((i / 16) * 2 * Math.PI),
      ]),
    });
    const ordered = nearestOrder([ring(20, 1), ring(0, 3), ring(8, 1)]);
    expect(ordered.map((l) => Math.round(l.perim))).toEqual([19, 6, 6]);
    expect(ordered[1].pts[0][0]).toBeCloseTo(7, 0);
    expect(ordered[2].pts[0][0]).toBeCloseTo(19, 0);
  });
});

describe("Text Path service with a picture", () => {
  beforeEach(() => {
    decoded.picture = picture(TWO_SQUARES);
  });

  const image = () => new File([new Uint8Array(4)], "logo.png", { type: "image/png" });

  it("traces a picture that comes down the pipeline", async () => {
    const svc = new TextPath(mockApp(), "b", {} as any, "tp");
    const out = await svc.process({ image: image() });
    expect(out!.pieces[0].label).toBe("logo");
    expect(svc.state.picture).toBe("logo");
  });

  it("traces a picture the file picker hands over and passes it on", async () => {
    const app = mockApp();
    const svc = new TextPath(app, "b", {} as any, "tp");
    await svc.send(image());
    expect(app.next).toHaveBeenCalledOnce();
    expect(app.next.mock.calls[0][1].pieces[0].label).toBe("logo");
    expect(app.notify).toHaveBeenCalledWith(svc, { progress: "" });
  });

  it("says so when a file is not a picture, and passes nothing on", async () => {
    const app = mockApp();
    const svc = new TextPath(app, "b", {} as any, "tp");
    await svc.send(new File(["a,b"], "rows.csv", { type: "text/csv" }));
    expect(app.next).toHaveBeenCalledWith(svc, null);
  });

  it("traces the last picture again when its settings change, not the text", async () => {
    const app = mockApp();
    const svc = new TextPath(app, "b", {} as any, "tp");
    await svc.process(image());
    svc.configure({ detail: 1 });
    expect(app.next).toHaveBeenCalledOnce();
    expect(app.next.mock.calls[0][1].pieces[0].reference).toHaveLength(1);

    // A change of font is about text, and the last thing drawn was a picture.
    svc.configure({ mode: "outline" });
    expect(app.next).toHaveBeenCalledOnce();
  });

  it("leaves a picture's settings alone while text is what was written", () => {
    const app = mockApp();
    const svc = new TextPath(app, "b", {} as any, "tp");
    svc.process("ready");
    svc.configure({ threshold: 40, ink: "light", detail: 3 });
    expect(app.next).not.toHaveBeenCalled();
    expect(svc.state).toMatchObject({ threshold: 40, ink: "light", detail: 3 });
  });

  it("keeps its settings within range", () => {
    const svc = new TextPath(mockApp(), "b", {} as any, "tp");
    svc.configure({ threshold: 140, detail: 0, ink: "purple" as any });
    expect(svc.state).toMatchObject({ threshold: 100, detail: 1, ink: "auto" });
  });
});
