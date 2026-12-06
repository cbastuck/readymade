# Audio Analyze

Reads a recording as music: its tempo and bar grid, its key and chords, and the
sections it is made of.

---

## Available in

| Runtime | Service ID |
|---|---|
| Python (hkp-python) | `audio-analyze` |

---

## What it does

Give it a recording's bytes — a `.wav`, `.flac`, `.mp3` or `.m4a`, from a
[File Source](./file-source.md) reading bytes — and it becomes a **job**: the
audio decoded to 48 kHz stereo, leading silence trimmed, and kept in the
runtime's music store. What goes on is the job's **manifest**, a document that
names the audio rather than carrying it, so the services after it —
[Stem Separate](./stem-separate.md), [BeatBloc Pack](./beatbloc-pack.md) — work
on tens of megabytes of audio without passing any of it along.

The manifest holds:

- **The grid.** The tempo, rounded to a whole BPM, and where every bar starts.
  Beat This! finds beats and downbeats; the bar lines are fitted to all the
  downbeats at once and then moved onto the attacks they mark, so a slice cut
  at a bar line starts on the hit, not a few milliseconds after it.
  `gridErrorMs` says how far the detected downbeats sit from the lines — a
  recording played live, not to a click, shows it here.
- **Harmony.** The key, and one chord per bar (major and minor triads).
- **Structure.** Sections where the music changes, long stretches cut into
  the 4- or 8-bar motif they repeat, a motif letter shared by sections that
  sound alike, and a suggested loop.

Times are BeatBloc's: one beat is a sixteenth note, a bar is 16 beats.

### Fixing what it heard

Tempo trackers sometimes hear half or double time, and a syncopated intro can
put Beat 1 on beat 3. `bpmMultiplier`, `bpmOverride` and `beat1OffsetBeats`
correct that, and processing `{}` analyses the last job again from the stored
audio — no upload, and the stems already separated for it are kept.

---

## Configuration

| Property | Type | Default | Description |
|---|---|---|---|
| `bpmOverride` | `number` | `0` | A fixed tempo (40–240); `0` detects it |
| `bpmMultiplier` | `0.5 \| 1 \| 2` | `1` | Halve or double the detected tempo |
| `beat1OffsetBeats` | `number` | `0` | Move Beat 1 by this many sixteenths |
| `trimLeadingSilence` | `boolean` | `true` | Drop silence before the music (applies to a new job) |
| `beatTracker` | `"auto" \| "beat-this" \| "librosa"` | `"auto"` | Beat This!, falling back to librosa |

Numbers may arrive as text, as a facade's text field sends them.

---

## Input / Output

| | Shape |
|---|---|
| **Input** | `BinaryData` — a recording; or `{ jobId }` — a job kept; or `{}` — the last job |
| **Output** | `JSON` — the job manifest: `{ jobId, sampleRate, durationSec, grid, harmony, structure, stems? }` |

On an error it notifies `{ status: "error", error }` and stops the pipeline.

Notifications carry `status` (`decoding`, `tracking-beats`, `reading-harmony`,
`finding-sections`, `idle`, `error`) and, when done, a summary a facade can
show: `bpm`, `detectedBpm`, `key`, `totalBars`, `chordsSummary`, `loopText`
and `sections` — rows of `section`, `bars`, `chords`, `motif`.

---

## Notes

Needs the `music` extra on hkp-python (`uv sync --extra music`); the Beat This!
model (~80 MB) downloads on first use. Without the extra the service says how to
install it.

A job belongs to the person whose run made it: two people dropping the same
recording do not share it. On a server without sign-in everything is one
person's.

Chords are read from the whole mix and are approximate where drums or vocals
dominate a bar.
