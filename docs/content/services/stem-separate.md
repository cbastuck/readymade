# Stem Separate

Splits a recording into its stems — drums, bass, vocals and the rest.

---

## Available in

| Runtime | Service ID |
|---|---|
| Python (hkp-python) | `stem-separate` |

---

## What it does

Takes a job from [Audio Analyze](./audio-analyze.md) and runs Demucs v4 over its
recording. Each stem is kept in the job beside the source, the same length to
the sample, so a slice of a stem and a slice of the recording at one grid
position are the same moment. The manifest goes on with `stems` naming them,
`stemStats` giving each one's level and stereo balance, and `stemModel`.

It also reads the job's **chords again from the stems** — bass and the rest,
without drums and voice, which blur a chord read from the whole mix — and
updates the manifest's `harmony` (`source: "stems"`). A bar with no harmony
(drums alone) is `N`.

**Separation is the slow step, and it happens once per job and model.** Stems
already made for the job are reused: analysing again with another tempo,
dropping the same recording a second time, or packing again from a
[Hold](./hold.md) costs nothing here. Choosing another `model` separates again.

It runs on Apple's GPU where there is one and on the CPU otherwise; a model that
fails on the GPU is run again on the CPU, and the run says so.

---

## Configuration

| Property | Type | Default | Description |
|---|---|---|---|
| `model` | `"htdemucs" \| "htdemucs_ft" \| "htdemucs_6s"` | `"htdemucs_ft"` | `htdemucs_ft` separates best and takes about four times as long; `htdemucs_6s` adds `guitar` and `piano` |
| `device` | `"auto" \| "mps" \| "cpu"` | `"auto"` | Where to run |

---

## Input / Output

| | Shape |
|---|---|
| **Input** | `JSON` — a job manifest, `{ jobId }`, or `{}` for the last job |
| **Output** | `JSON` — the manifest with `stems`, `stemStats`, `stemModel` |

Notifications carry `status` (`loading`, `separating`, `idle`, `error`),
`detail` while loading or separating, and when done `stems` — rows of `stem`,
`rmsDb`, `pan` — `lastDevice` (`cache` when nothing had to be separated) and
`elapsedSec`, and the chords as the stems have them: `key`, `chordsSummary`.

---

## Notes

Needs the `music` extra on hkp-python. Demucs downloads its weights on first use
(`htdemucs_ft`: ~300 MB). A 40-second recording takes about 40 seconds with
`htdemucs_ft` on an M1 Pro.
