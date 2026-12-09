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

The look: a dark field with a dot grid, the original line faintly dashed
underneath, the circles in cyan where they turn counter-clockwise and violet
where they turn clockwise, and a glowing pen tip. A line at the top says which
word is being written, how many of its circles are drawn, and how much of the
shape those circles keep.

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
  "action": { "serviceUuid": "epicycles", "configure": { "circles": "{{value}}" } } }
```

The widget draws a service in the browser showing the facade, so it belongs
on a browser runtime.

---

## Typical uses

- Text Input → [Text Path](text-path.md) → [Fourier Series](fourier-series.md) →
  **Epicycles** → Monitor: circles writing a sentence, the monitor listing each
  word as it is finished.
- **Epicycles** → Filter (`event === "complete"`) → Speech Synth: read the
  sentence aloud once it is written.
