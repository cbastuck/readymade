/**
 * Service Documentation
 * Service ID: hookup.to/service/text-path
 * Service Name: Text Path
 * Modes: handwriting | outline
 * Key Config: mode, font, words, wrap, flourish
 * IO: in=string | { text } -> out={ bounds, pieces: [{ label, points, penDown, reference, circles }] }
 *
 * Writes text as closed 2-D paths, one per word (or one for the whole text),
 * laid out on lines in a shared frame. What a Fourier Series turns into circles
 * and Epicycles draws, but any service that follows a line can use it.
 */

import { AppInstance, ServiceClass } from "hkp-frontend/src/types";
import ServiceBase from "./ServiceBase";
import TextPathUI from "./TextPathUI";
import {
  OUTLINE_FONT_NAMES,
  OutlineFont,
  TEXT_PATH_MODES,
  TextPathMode,
} from "./text-path-modes";
import { layoutText } from "./epicycles/textPath";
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
};

const SHAPE_KEYS = ["mode", "font", "words", "wrap", "flourish"] as const;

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
  // Whether this session has written anything, so a change of style redraws
  // it — but restoring a saved board does not emit on its own.
  private written = false;

  constructor(app: AppInstance, board: string, descriptor: ServiceClass, id: string) {
    super(app, board, descriptor, id, {
      mode: "handwriting",
      font: "serif",
      words: true,
      wrap: 16,
      flourish: true,
      text: "",
    });
  }

  configure(config: Partial<State>) {
    const { mode, font, words, wrap, flourish, text } = config || {};
    let reshaped = false;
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
    this.app.notify(this, pick(this.state, [...SHAPE_KEYS, "text"]));

    if (reshaped && this.written && this.state.text.trim()) {
      const result = this.write(this.state.text);
      if (result) {
        this.app.next(this, result);
      }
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

  process(input: unknown): PathSet | null {
    const text = textOf(input);
    if (text === null || !text.trim()) {
      return null;
    }
    this.state.text = text;
    this.app.notify(this, { text });
    this.written = true;
    return this.write(text);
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
