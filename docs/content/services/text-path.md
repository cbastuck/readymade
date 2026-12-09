# Text Path

Writes text as closed lines, one per word, laid out on lines the way the text
reads — or traces a picture's outlines into one.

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

### Pictures

Hand it a picture instead and it traces the picture's outlines. The picture is
shrunk to 320 pixels on its longest side, cut into ink and paper at a
`threshold`, and the outline of every patch of ink is traced, holes included.
The longest `detail` outlines are kept and joined, nearest first, by pen-up
bridges into **one** closed line — a single piece, drawn in one lap.

What comes out well is whatever has a clear edge between ink and paper: a logo,
a silhouette, a drawing on paper, a high-contrast photo. A busy photo turns
into many small outlines; fewer `detail` keeps the ones that matter. A picture
with a transparent background is traced by its shape — what is opaque is ink,
whatever its colour.

- **`threshold`** — where ink and paper part, in percent of white. `0` finds the
  cut from the picture itself.
- **`ink`** — which side of the cut is drawn. `auto` takes as paper whatever the
  picture's border mostly is, so dark on light and light on dark both work;
  `dark` and `light` say it outright.

Changing any of the three after a picture was traced traces the same picture
again and passes it on; changing a text setting does not, and the other way
round. A facade's `file-pick` widget hands it a picture directly, and its
`progressServiceUuid` can name this service to show the tracing.

---

## Configuration

| Property | Type | Default | Description |
|---|---|---|---|
| `mode` | `"handwriting"` \| `"outline"` | `"handwriting"` | How a word is written |
| `font` | `"serif"` \| `"sans"` \| `"script"` | `"serif"` | The font for `outline` |
| `words` | `boolean` | `true` | One line per word; `false` writes the whole text as one |
| `wrap` | `number` | `16` | Line width, in units about one letter wide; `0` keeps everything on one line |
| `flourish` | `boolean` | `true` | Handwriting only: draw the underline that closes each word |
| `threshold` | `number` | `0` | Pictures: the cut between ink and paper, in percent of white; `0` finds it from the picture |
| `ink` | `"auto"` \| `"dark"` \| `"light"` | `"auto"` | Pictures: which side of the cut is drawn; `auto` takes the border as paper |
| `detail` | `number` | `24` | Pictures: how many outlines are kept, longest first (1–80) |

---

## Input / Output

| | Shape |
|---|---|
| **Input** | A string, a number, or `{ "text": "…" }` — or a picture: a `Blob` or `File`, or `{ "image": … }` (what [Camera](camera.md) sends) or `{ "file": … }` |
| **Output** | `{ bounds, pieces: [{ label, points, penDown, reference, circles }] }` |

- **`points`** — `[x, y]` samples of the closed line, evenly spaced, y growing
  downwards. The baseline is at `y = 0` and a lowercase letter reaches up to
  `y = -1`. A picture's longest side is 10 units, from its top-left corner.
- **`penDown`** — one flag per sample: whether the pen touches the paper on
  the way to the next one.
- **`reference`** — what the line was made from (`{ points, closed }` each), for
  drawing faintly underneath.
- **`circles`** — how many Fourier circles draw this word well; Epicycles uses
  it unless told otherwise.
- **`bounds`** — the extent of everything, so a renderer can fit the whole text.

Empty text passes nothing on, and so does a picture in which nothing could be
traced — the service says why.

---

## Typical uses

- Text Input → **Text Path** → [Fourier Series](fourier-series.md) → [Epicycles](epicycles.md):
  circles writing out whatever is typed.
- File pick → **Text Path** → Fourier Series → Epicycles: circles drawing a
  logo or a sketch.
- Camera → **Text Path** → Fourier Series → Epicycles: circles drawing a
  silhouette held up to the camera.
- **Text Path** → Map → a plotter or laser service: the same lines as pen
  moves, with `penDown` saying when to lift.
