/**
 * Service Documentation
 * Service ID: hookup.to/service/text-path
 * Service Name: Text Path
 * Modes: handwriting | outline
 * Key Config: mode, font, words, wrap, flourish, threshold, ink, detail
 * IO: in=string | { text } | image (Blob, File, { image }, { file })
 *     -> out={ bounds, pieces: [{ label, points, penDown, reference, circles }] }
 *
 * Writes text as closed 2-D paths, one per word (or one for the whole text),
 * laid out on lines in a shared frame — or traces a picture's outlines into
 * one path. What a Fourier Series turns into circles and Epicycles draws, but
 * any service that follows a line can use it. A facade's file-pick hands it a
 * picture through `send`.
 */

import { AppInstance, ServiceClass } from "hkp-frontend/src/types";
import ServiceBase from "./ServiceBase";
import TextPathUI from "./TextPathUI";
import {
  OUTLINE_FONT_NAMES,
  OutlineFont,
  PICTURE_INKS,
  PictureInk,
  TEXT_PATH_MODES,
  TextPathMode,
} from "./text-path-modes";
import { layoutText } from "./epicycles/textPath";
import { Picture, decodePicture, pictureOf, tracePicture } from "./epicycles/imagePath";
import type { PathSet } from "./epicycles/fourier";

const serviceId = "hookup.to/service/text-path";
const serviceName = "Text Path";

type State = {
  mode: TextPathMode;
  font: OutlineFont;
  // One piece per word; false writes the whole text as one.
  words: boolean;
  // Line width in glyph units — roughly letters; 0 keeps everything on one line.
  wrap: number;
  // Handwriting only: draw the underline flourish that closes each word.
  flourish: boolean;
  // What was last written, shown in the panel.
  text: string;
  // Pictures: where ink and paper part, in percent of white — 0 finds it
  // from the picture.
  threshold: number;
  // Pictures: which side of the threshold is drawn.
  ink: PictureInk;
  // Pictures: how many outlines are kept, longest first.
  detail: number;
  // What was last traced, shown in the panel; "" when it was text.
  picture: string;
};

const TEXT_KEYS = ["mode", "font", "words", "wrap", "flourish"] as const;
const PICTURE_KEYS = ["threshold", "ink", "detail"] as const;
const MAX_DETAIL = 80;

export function textOf(input: unknown): string | null {
  if (typeof input === "string") {
    return input;
  }
  if (typeof input === "number") {
    return String(input);
  }
  if (input && typeof input === "object" && "text" in input) {
    const { text } = input as { text: unknown };
    return typeof text === "string" || typeof text === "number" ? String(text) : null;
  }
  return null;
}

export class TextPath extends ServiceBase<State> {
  // What this session last drew, so a change of style redraws it — but
  // restoring a saved board does not emit on its own. A picture is kept as
  // tones, so it can be traced again without decoding it again.
  private last: { kind: "text" } | { kind: "picture"; picture: Picture } | null = null;

  constructor(app: AppInstance, board: string, descriptor: ServiceClass, id: string) {
    super(app, board, descriptor, id, {
      mode: "handwriting",
      font: "serif",
      words: true,
      wrap: 16,
      flourish: true,
      text: "",
      threshold: 0,
      ink: "auto",
      detail: 24,
      picture: "",
    });
  }

  configure(config: Partial<State>) {
    const { mode, font, words, wrap, flourish, text, threshold, ink, detail } = config || {};
    let reshaped = false;
    let retraced = false;
    if (mode !== undefined && TEXT_PATH_MODES.includes(mode) && mode !== this.state.mode) {
      this.state.mode = mode;
      reshaped = true;
    }
    if (font !== undefined && OUTLINE_FONT_NAMES.includes(font) && font !== this.state.font) {
      this.state.font = font;
      reshaped = true;
    }
    if (words !== undefined && !!words !== this.state.words) {
      this.state.words = !!words;
      reshaped = true;
    }
    if (wrap !== undefined && Number.isFinite(Number(wrap)) && Number(wrap) !== this.state.wrap) {
      this.state.wrap = Math.max(0, Number(wrap));
      reshaped = true;
    }
    if (flourish !== undefined && !!flourish !== this.state.flourish) {
      this.state.flourish = !!flourish;
      reshaped = true;
    }
    if (text !== undefined) {
      this.state.text = String(text);
    }
    if (threshold !== undefined && Number.isFinite(Number(threshold))) {
      const value = Math.max(0, Math.min(100, Math.round(Number(threshold))));
      retraced ||= value !== this.state.threshold;
      this.state.threshold = value;
    }
    if (ink !== undefined && PICTURE_INKS.includes(ink) && ink !== this.state.ink) {
      this.state.ink = ink;
      retraced = true;
    }
    if (detail !== undefined && Number.isFinite(Number(detail))) {
      const value = Math.max(1, Math.min(MAX_DETAIL, Math.round(Number(detail))));
      retraced ||= value !== this.state.detail;
      this.state.detail = value;
    }
    this.app.notify(this, pick(this.state, [...TEXT_KEYS, ...PICTURE_KEYS, "text"]));

    const result =
      reshaped && this.last?.kind === "text" && this.state.text.trim()
        ? this.write(this.state.text)
        : retraced && this.last?.kind === "picture"
          ? this.trace(this.last.picture)
          : null;
    if (result) {
      this.app.next(this, result);
    }
  }

  /** Shapes `text` as configured; null when nothing in it can be drawn. */
  write(text: string): PathSet | null {
    const result = layoutText(text, {
      mode: this.state.mode,
      font: this.state.font,
      words: this.state.words,
      wrap: this.state.wrap,
      flourish: this.state.flourish,
    });
    if (!result) {
      this.pushErrorNotification(
        this.state.mode === "handwriting"
          ? `Nothing in "${text}" can be handwritten`
          : `Could not trace the outline of "${text}"`,
      );
    }
    return result;
  }

  /** Traces `picture` as configured; null when nothing in it has an outline. */
  trace(picture: Picture): PathSet | null {
    const result = tracePicture(picture, {
      threshold: this.state.threshold,
      ink: this.state.ink,
      detail: this.state.detail,
    });
    if (!result) {
      this.pushErrorNotification(
        `Found no shape in ${picture.label} — try another threshold or ink`,
      );
    }
    return result;
  }

  /** Decodes and traces a picture, remembering it for a change of settings. */
  async readPicture(source: Parameters<typeof decodePicture>[0], label: string) {
    this.app.notify(this, { progress: `Tracing ${label}…` });
    let picture: Picture | null = null;
    try {
      picture = await decodePicture(source, label);
    } catch {
      picture = null;
    }
    this.app.notify(this, { progress: "" });
    if (!picture) {
      this.pushErrorNotification(`Could not read ${label} as a picture`);
      return null;
    }
    this.last = { kind: "picture", picture };
    this.state.picture = label;
    this.app.notify(this, { picture: label });
    return this.trace(picture);
  }

  /**
   * One picture, handed over by a facade's `file-pick` widget: traced and
   * passed on like one that came down the pipeline. `progress` is what the
   * widget shows while it waits, and an empty one tells it the file has gone on.
   */
  async send(file: File): Promise<void> {
    const resume =
      this.app.defer?.(this) ?? ((result: unknown) => this.app.next(this, result));
    const found = pictureOf(file);
    if (!found) {
      this.app.notify(this, { progress: "" });
      this.pushErrorNotification(`${file.name} is not a picture`);
      resume(null);
      return;
    }
    resume(await this.readPicture(found.source, found.label));
  }

  // Text is written there and then; a picture has to be decoded first.
  process(input: string | number | { text: unknown }): PathSet | null;
  process(input: unknown): PathSet | null | Promise<PathSet | null>;
  process(input: unknown): PathSet | null | Promise<PathSet | null> {
    const text = textOf(input);
    if (text !== null) {
      if (!text.trim()) {
        return null;
      }
      this.state.text = text;
      this.state.picture = "";
      this.app.notify(this, { text, picture: "" });
      this.last = { kind: "text" };
      return this.write(text);
    }
    const found = pictureOf(input);
    return found ? this.readPicture(found.source, found.label) : null;
  }
}

function pick<T extends object, K extends keyof T>(obj: T, keys: readonly K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const k of keys) {
    out[k] = obj[k];
  }
  return out;
}

export default {
  serviceName,
  serviceId,
  create: (app: AppInstance, board: string, descriptor: ServiceClass, id: string) =>
    new TextPath(app, board, descriptor, id),
  createUI: TextPathUI,
};
