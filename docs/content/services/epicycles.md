# Epicycles

Draws rotating circles writing out each word of a Fourier series, one lap per word.

---

## Available in

| Runtime | Service ID |
|---|---|
| Browser | `hookup.to/service/epicycles` |

---

## What it does

Epicycles takes what a [Fourier Series](fourier-series.md) made of a set of
lines and draws it as it is written: the circles turning, the pen at the end
of the chain, and the ink it leaves. Each line — a word, coming from
[Text Path](text-path.md) — gets one lap. When a word is finished it stays on
the page in amber and the circles move on to the next, so a sentence builds
up word by word. After the last word the circles keep tracing it, or, with
`loop`, start the sentence over.

### As a flipbook

With `flipbook` on, nothing stays on the page: each line replaces the one
before and is drawn whole from the start, while the circles sweep round it
once. That is how the frames of an animation play, such as a
[Figure](figure.md) walking, bouncing or talking. Together with `loop` and
a short `cycleSeconds` (a quarter of a second gives four frames a second),
the circles play the frames round and round. A lap event still goes down the
pipeline for every frame.

The look: a dark field with a dot grid, the original line faintly dashed
underneath, the circles in cyan where they turn counter-clockwise and violet
where they turn clockwise, and a glowing pen tip. A line at the top says which
word is being written, how many of its circles are drawn, their energy and
the shape error.

### Energy

Energy is how much of the original line the drawn circles keep: the share of
all circles' squared radii that the drawn ones carry. By Parseval's theorem
that is exactly how close the circles come to the original — 100% when every
circle is drawn, less as the small ones are left out and the corners round
off. The largest circles carry most of it: a handwritten word is past 99%
with a couple of dozen of its circles, and the remaining fraction of a
percent is what its detail is made of. So the percentage is shown with as
many decimals as it takes not to round up.

### Shape error

Because energy crowds up against 100%, the shape error says the same thing in
a way that follows what the eye sees: how far the circles' curve is from the
original, as the RMS distance between the two relative to the original's RMS
distance from its centre. The circles left out carry exactly the squared
error, so it is √(1 − energy). For a handwritten "ready":

| Circles | Energy | Shape error |
|---|---|---|
| 1 | 59.0% | 64.0% |
| 12 | 97.3% | 16.3% |
| 30 | 99.82% | 4.2% |
| 76 | 99.990% | 1.0% |
| all 179 | 100% | 0% |

The service keeps both figures in its state as `reconstruction`, for a
facade to show; they are not saved with the board:

```json
{ "word": "ready", "piece": 0, "words": 3, "circles": 76, "of": 179,
  "energy": 0.9999, "percent": "99.990%",
  "shapeError": 0.0099, "shapeErrorPercent": "1.0%" }
```

It changes when a new word starts, when the circle count changes, and when new
input arrives.

The pen lifts where the line says it does — over the bridges between the
letters of an outlined word — unless `penLift` is off, which shows the whole
path the circles take.

### Where the animation runs

The service keeps the **clock**: when the sequence started, how fast it runs,
whether it is paused. Each view — the service panel, and the facade's
`epicycles` widget — draws on every animation frame from that clock, so all
of them show the same moment, nothing is sent through the pipeline per frame,
and a board nobody is looking at draws nothing.

What does go down the pipeline is the progress: an event each time a word is
finished, and one when the whole sequence is. Whatever follows can react to
the writing — speak the word, capture the drawing, move on to the next text.

---

## Configuration

| Property | Type | Default | Description |
|---|---|---|---|
| `playing` | `boolean` | `true` | Paused keeps the current moment; new input starts playing |
| `speed` | `number` | `1` | Multiplies how fast the circles turn |
| `cycleSeconds` | `number` | `11` | Seconds one lap takes at speed 1 |
| `circles` | `number` | `0` | Circles drawn per word; `0` lets each word say how many it needs |
| `showOriginal` | `boolean` | `true` | Draw the original line faintly dashed |
| `showEpicycles` | `boolean` | `true` | Draw the circles and their arms (the pen tip is always drawn) |
| `penLift` | `boolean` | `true` | Lift the pen where the line says to |
| `loop` | `boolean` | `false` | Start over after the last word |
| `flipbook` | `boolean` | `false` | Each line replaces the one before and is drawn whole, for the frames of an animation |
| `background` | `string` | `"#07090f"` | The canvas behind the drawing, as `#rgb` or `#rrggbb` |
| `ink` | `string` | `"#f6b94c"` | What the words are written in; the trace, its glow and the pen tip are tinted from it |

Two more things a configure can say: `"restart": true` starts the sequence
from the first word, and any on/off setting above takes `"toggle"` instead of
a value, so one facade button can flip it.

---

## Input / Output

| | Shape |
|---|---|
| **Input** | The output of [Fourier Series](fourier-series.md): `{ bounds, pieces: [{ dc, terms, … }] }`, or a single piece |
| **Output** | Nothing when input arrives. Then, as the drawing goes: `{ "event": "lap", "piece", "label", "lap" }` when a word is finished and `{ "event": "complete", "labels" }` when all are |

A new input replaces what is being drawn and starts from its first word.

---

## In a facade

```json
{ "type": "epicycles", "serviceUuid": "epicycles", "height": 460 }
```

`width` defaults to the full slot and `height` to 420. Buttons and knobs
around it configure the service:

```json
{ "type": "button", "label": "Play / Pause",
  "action": { "serviceUuid": "epicycles", "configure": { "playing": "toggle" } } },
{ "type": "knob", "label": "Circles", "min": 1, "max": 400, "defaultValue": 120,
  "action": { "serviceUuid": "epicycles", "configure": { "circles": "{{value}}" } } },
{ "type": "text", "label": "Energy",
  "source": { "serviceUuid": "epicycles", "path": "reconstruction.percent" } },
{ "type": "text", "label": "Shape error",
  "source": { "serviceUuid": "epicycles", "path": "reconstruction.shapeErrorPercent" } },
{ "type": "color-picker", "label": "Ink", "defaultValue": "#f6b94c",
  "source": { "serviceUuid": "epicycles", "path": "ink" },
  "action": { "serviceUuid": "epicycles", "configure": { "ink": "{{value}}" } } }
```

On a light background the grid, the faint original and the text at the top
turn dark so they stay visible, and the circles take deeper tones of their
cyan and violet.

The widget draws a service in the browser showing the facade, so it belongs
on a browser runtime.

---

## Typical uses

- Text Input → [Text Path](text-path.md) → [Fourier Series](fourier-series.md) →
  **Epicycles** → Monitor: circles writing a sentence, the monitor listing each
  word as it is finished.
- **Epicycles** → Filter (`event === "complete"`) → Speech Synth: read the
  sentence aloud once it is written.
- [Figure](figure.md) → [Fourier Series](fourier-series.md) → **Epicycles**
  (`flipbook`, `loop`): an animated figure drawn by circles.
