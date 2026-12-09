# Text Path

Writes text as closed lines, one per word, laid out on lines the way the text reads.

---

## Available in

| Runtime | Service ID |
|---|---|
| Browser | `hookup.to/service/text-path` |

---

## What it does

Text Path turns a word or a sentence into lines a pen could follow. Each word
becomes one **closed** line — it ends where it started — so anything that
retraces a loop, such as a [Fourier Series](fourier-series.md), can work with
it. A sentence becomes one line per word, each already in its place, so a
drawing of all of them reads as the sentence.

It writes in one of two ways:

- **Handwriting** — connected cursive, one unbroken stroke per word. An
  underline flourish carries the pen from the end of the word back to its
  start; turn `flourish` off and that return is still there, but pen-up.
- **Outline** — the word set in a font (serif, sans or script), the outline of
  every letter traced. A word with several outlines joins them with short
  pen-up bridges, so it is still one line, and the bridges say where not to
  draw.

Words with nothing that can be drawn — a character the handwriting has no
glyph for — are left out.

The service panel has a field to write into directly. Changing the style after
something has been written writes it again in the new style and passes it on,
so a facade button that sets `mode` redraws what is on screen.

---

## Configuration

| Property | Type | Default | Description |
|---|---|---|---|
| `mode` | `"handwriting"` \| `"outline"` | `"handwriting"` | How a word is written |
| `font` | `"serif"` \| `"sans"` \| `"script"` | `"serif"` | The font for `outline` |
| `words` | `boolean` | `true` | One line per word; `false` writes the whole text as one |
| `wrap` | `number` | `16` | Line width, in units about one letter wide; `0` keeps everything on one line |
| `flourish` | `boolean` | `true` | Handwriting only: draw the underline that closes each word |

---

## Input / Output

| | Shape |
|---|---|
| **Input** | A string, a number, or `{ "text": "…" }` |
| **Output** | `{ bounds, pieces: [{ label, points, penDown, reference, circles }] }` |

- **`points`** — `[x, y]` samples of the closed line, evenly spaced, y growing
  downwards. The baseline is at `y = 0` and a lowercase letter reaches up to
  `y = -1`.
- **`penDown`** — one flag per sample: whether the pen touches the paper on
  the way to the next one.
- **`reference`** — what the line was made from (`{ points, closed }` each), for
  drawing faintly underneath.
- **`circles`** — how many Fourier circles draw this word well; Epicycles uses
  it unless told otherwise.
- **`bounds`** — the extent of everything, so a renderer can fit the whole text.

Empty text passes nothing on.

---

## Typical uses

- Text Input → **Text Path** → [Fourier Series](fourier-series.md) → [Epicycles](epicycles.md):
  circles writing out whatever is typed.
- **Text Path** → Map → a plotter or laser service: the same lines as pen
  moves, with `penDown` saying when to lift.
