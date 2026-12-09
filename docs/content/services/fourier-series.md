# Fourier Series

Turns closed lines into rotating circles that retrace them.

---

## Available in

| Runtime | Service ID |
|---|---|
| Browser | `hookup.to/service/fourier-series` |

---

## What it does

Any closed line can be drawn by circles turning on circles: each turns at
its own whole-number speed, the next one rides on its rim, and the point at
the end of the chain traces the line once per lap. Fourier Series finds those
circles — the complex discrete Fourier transform of the line, each point read
as `x + iy`.

The circles come back **largest first**. Keeping only the first few gives a
smooth, rounded version of the line; adding more brings the corners and the
detail back. A renderer decides how many to use, so changing that needs no new
transform.

A line with `n` points gives `n − 1` circles plus a centre. With `samples` set,
every line is first resampled to that many points, evenly spaced along it —
useful for lines drawn by hand, whose points bunch up where the hand slowed
down. Lines from [Text Path](text-path.md) are already even, so the default
takes points as they come.

Everything a line carries besides its points — its label, its pen-up flags,
the reference it was made from, a suggested circle count — passes through.

---

## Configuration

| Property | Type | Default | Description |
|---|---|---|---|
| `samples` | `number` | `0` | Resample each line to this many points first; `0` uses them as given (at most 2048) |

---

## Input / Output

| | Shape |
|---|---|
| **Input** | A set of lines `{ bounds?, pieces: [{ points, penDown?, … }] }`, one line `{ points, penDown? }`, or a bare list of points. Points are `[x, y]` or `{ x, y }`. |
| **Output** | `{ bounds, pieces: [{ label, dc, terms, energy, penDown, reference, circles }] }` |

- **`dc`** — `[x, y]`, the centre the first circle turns around.
- **`terms`** — `[{ freq, amp, phase }]`, largest `amp` first: `freq` is turns per
  lap (negative is clockwise), `amp` the radius, `phase` the starting angle.
- **`energy`** — the sum of every `amp²`; what the first `k` circles carry of it
  says how much of the shape they keep.

Input that holds no points passes nothing on.

---

## Typical uses

- [Text Path](text-path.md) → **Fourier Series** → [Epicycles](epicycles.md): circles
  writing words.
- Injector (a list of points) → **Fourier Series** (`samples: 200`) →
  [Epicycles](epicycles.md): any shape, drawn by circles.
