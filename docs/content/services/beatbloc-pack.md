# BeatBloc Pack

Writes a job as a BeatBloc piece — a `.beatbloc` file BeatBloc opens on the web,
the desktop and iOS.

---

## Available in

| Runtime | Service ID |
|---|---|
| Python (hkp-python) | `beatbloc-pack` |

---

## What it does

Takes a job that [Audio Analyze](./audio-analyze.md) read and
[Stem Separate](./stem-separate.md) split, and packs it in BeatBloc's format, version 4:
a ZIP of `piece.json` and its sounds as FLAC.

The piece follows the job's sections. The root box plays one box per section in
order, and each section box has a lane per part holding that part for that
section. A part with nothing in a section is left out of it.

**The parts are lane specs.** Given a job alone, every stem is a part, as audio.
Given a [Tracks](./tracks.md) reducer's `{ input, results }` — one
[Audio Transcribe](./audio-transcribe.md) per track — each answer is one, or
several:

| LaneSpec `representation` | Becomes, per section |
|---|---|
| `steps` | A step row on a sampler playing its one-shot, `velocity` where a hit is not full |
| `notes` | A notes item on a sampler at its `root`; a note running past the section is cut at its end |
| `audio` with `source` | The stem cut on the grid |
| `audio` with `events.clips` | Each clip, or the part of it inside the section, with empty step rows as rests between |

A part's `reverbAmount` becomes a reverb on its lane. A track that answered
nothing leaves no lane. The loop is the
one the analysis suggested unless the configuration says otherwise.

**Every clip plays at 1.0×.** BeatBloc stretches an audio clip like tape to fill
its beats, so a clip a few samples long or short plays slightly out of tune.
Clips are cut at the grid's exact sample positions to exactly
`round(beats × secondsPerBeat × sampleRate)` frames, each sound records
`sourceBpm`, and 1.5 ms fades keep a loop point from clicking. Rendered by
BeatBloc, the piece lines up with the recording sample for sample.

**Packing again takes a moment.** Given only `{ jobId }` — what a
[Hold](./hold.md) keeping the job replays — it reads the job's manifest and stems
from the music store, so a new loop or name is a new file in well under a
second.

---

## Configuration

| Property | Type | Default | Description |
|---|---|---|---|
| `pieceName` | `string` | `""` | The piece's name; empty uses the job's title, or "Reconstruction" |
| `loopMode` | `"auto" \| "intro" \| "region" \| "off"` | `"auto"` | `intro` plays what comes before the loop once, then loops; `region` loops from the start of the region; `off` keeps the markers and plays once. `auto` is `intro` when the loop does not start at bar 0 |
| `loopStartBar` | `number` | `-1` | First bar of the loop (0-based); `-1` is the suggested one |
| `loopEndBar` | `number` | `-1` | Bar after the loop; `-1` is the suggested one |
| `sampleFormat` | `"flac" \| "float32" \| "pcm16"` | `"flac"` | 24-bit FLAC as BeatBloc writes it; or every sound as WAV, 32-bit float or 16-bit PCM |
| `silenceDb` | `number` | `-55` | A clip quieter than this is left out |

---

## Input / Output

| | Shape |
|---|---|
| **Input** | `JSON` — a job manifest, `{ jobId }`, `{}` for the last job, or a [Tracks](./tracks.md) reducer's `{ input, results }` (each result a LaneSpec, a list of them, or null) |
| **Output** | `BinaryData` — the `.beatbloc` file |

Notifications carry `status` and, when done, `pieceName`, `bpm`, `bars`,
`boxesCount`, `loop`, `zipSize`, `filename` (the piece's name as a file name),
`lanesReport` — rows of `lane`, `mode`, `confidence`, `items`, `warnings` — and
`warnings`.

---

## Notes

What it writes passes BeatBloc's own check:

```bash
node beatblocs-web/scripts/beatbloc.mjs validate --strict piece.beatbloc   # in BeatBloc's repository
```

Each section box is used once in the piece, lanes are named, sound files are
`sounds/<id>.flac`, and the ZIP is stored uncompressed (FLAC is compressed
already) with fixed timestamps, so the same job packs to the same bytes.

Sounds are written the way BeatBloc writes them: 24-bit FLAC, except a sound
that goes past full scale, which would clip as integer samples, or is shorter
than 16 frames. Those stay 32-bit float WAV. Four stems of a 40-second recording
come to about 20 MB as FLAC and about 45 MB as float WAV. FLAC needs
`soundfile`, which the `music` extra installs; without it the piece is written
as float WAV and says so in its warnings.
