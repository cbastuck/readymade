# Figure

Draws a little animated figure (a stickman walking in the park, a bouncy car, a talking old man) as one closed line per frame.

---

## Available in

| Runtime | Service ID |
|---|---|
| Browser | `hookup.to/service/figure` |

---

## What it does

Figure is a set of little animations, each frame drawn as one closed line,
the way a pen would draw it without lifting. Hand them to a
[Fourier Series](fourier-series.md) and each frame turns into circles; hand
those to [Epicycles](epicycles.md) with `flipbook` on and the circles play
the frames one after the other, each replacing the last.

There are three figures:

- **Stickman in the park** (`stickman`): a stickman in a cap walking, knees
  bending and arms swinging, with a tree swaying beside him and a tuft of
  grass going by.
- **Bouncy car** (`car`): a car bouncing along on its springs, the spokes of
  its wheels turning, a pennant waving from the antenna, exhaust puffing out
  behind and a bump in the road going by.
- **Talking old man** (`oldman`): an old man in profile telling a story. His
  mouth, jaw and beard move with what he says, his eyebrow goes up, his
  moustache puffs, and he nods and blinks behind his spectacles.

Each figure is one loop of movement, and `frames` says how finely it is cut:
16 frames is the classic flipbook, more is smoother, fewer is jerkier. The
last frame runs back into the first, so a looping flipbook never jumps.

Every frame is in the same frame of reference, so the ground, the road and
the tree stay where they are and only what moves moves. Each frame is
resampled to 256 points spaced evenly along its line, which gives each one
the same number of circles. Each frame suggests 72 of them, enough for the
cap, the spokes and the spectacles to read clearly. Each frame also carries
its exact line as the reference Epicycles draws faintly underneath when
`showOriginal` is on.

---

## Configuration

| Property | Type | Default | Description |
|---|---|---|---|
| `figure` | `"stickman"` \| `"car"` \| `"oldman"` | `"stickman"` | Which figure to draw |
| `frames` | `number` | `16` | Frames per loop of the movement, 2 to 64 |

Once the figure has been drawn, changing either setting draws it again.
Restoring a saved board does not draw it on its own: something has to
arrive first, such as a facade's `init` action.

---

## Input / Output

| | Shape |
|---|---|
| **Input** | Anything. A figure's name (`"car"`) switches to that figure first |
| **Output** | `{ bounds, pieces: [{ label, points, reference, circles }] }`: one piece per frame, all in one `bounds` |

---

## Typical uses

- **Figure** → [Fourier Series](fourier-series.md) →
  [Epicycles](epicycles.md) (`flipbook`, `loop`, `cycleSeconds: 0.25`): a
  stickman walking, four frames a second, drawn by circles.
- Facade buttons sending `"stickman"`, `"car"` or `"oldman"` to **Figure**
  as a `process` action, to switch between them.
