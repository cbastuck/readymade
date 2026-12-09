# Audio Transcribe

Turns one stem of a recording into a part you can edit: drum hits, a bass
line, chords and a melody as notes, or vocal phrases cut on whole bars.

---

## Available in

| Runtime | Service ID |
|---|---|
| Python (hkp-python) | `audio-transcribe` |

---

## What it does

It takes a job that [Audio Analyze](./audio-analyze.md) read and
[Stem Separate](./stem-separate.md) split, picks one `stem`, and writes it the
way a sequencer holds music — on the job's grid, one beat a sixteenth note:

| `mode` | Stem it is made for | What comes out |
|---|---|---|
| `drums-steps` | `drums` | Kick, snare and hat as three step lanes, each with a one-shot cut from the stem at the hit where that drum sounds most alone |
| `mono-bass` | `bass` | A bass line as notes, and a bass instrument to play them |
| `poly-notes` | `other`, `piano`, `guitar` | Held notes (8 beats or more) as a Chords lane on a pad, the rest as a Lead lane on a pluck — Spotify's Basic Pitch hears them, the job's chords clean them up |
| `vocal-phrases` | `vocals` | The phrases as audio clips, each widened to whole bars with its tail kept, so nothing is cut mid-word and every clip plays at 1.0× |
| `audio-clip` | any | The stem as it sounds, cut on the bars |

Without a `mode` each stem gets the one in its row.

**Every transcription says how sure it is.** Drums score by how many of their
attacks fall on the grid (corrected for chance), notes by how well they
account for what the stem sounds like bar by bar. Below `confidenceThreshold`
the stem goes on as audio instead, with a warning that says why — a sampled
breakbeat or a distorted chord wall stays as it sounds rather than becoming a
wrong part. A threshold of `0` always transcribes.

What it answers is a **LaneSpec** — or a list of them when one stem becomes
several lanes — which [BeatBloc Pack](./beatbloc-pack.md) lays into the piece.
It is made to sit one per branch of a [Tracks](./tracks.md), reduced by
BeatBloc Pack:

```json
{ "uuid": "lanes", "serviceId": "tracks", "state": {
    "tracks": [
      { "name": "drums", "pipeline": [{ "instanceId": "drums", "serviceId": "audio-transcribe", "state": { "stem": "drums" } }] },
      { "name": "bass",  "pipeline": [{ "instanceId": "bass",  "serviceId": "audio-transcribe", "state": { "stem": "bass" } }] }
    ],
    "reduce": [{ "instanceId": "pack", "serviceId": "beatbloc-pack" }] } }
```

An answer is kept with the job, so running the pipeline again with nothing
about this stem changed — another loop, another name — does not transcribe it
again.

---

## Configuration

| Property | Type | Default | Description |
|---|---|---|---|
| `stem` | `string` | `"other"` | Which stem: `drums`, `bass`, `other`, `vocals` (`guitar`, `piano` with `htdemucs_6s`) |
| `mode` | see above, or `""` | `""` | How to write it; empty picks by stem |
| `confidenceThreshold` | `number` | `0.45` | Below this the stem goes on as audio; `0` always transcribes |
| `quantize` | `"16th" \| "8th"` | `"16th"` | The grid notes are placed on |
| `chordSnap` | `boolean` | `true` | Drop quiet notes outside the bar's chord (`poly-notes`) |
| `instrument` | `"auto" \| "bass" \| "sub" \| "pad" \| "pluck"` | `"auto"` | What plays the notes |
| `reverb` | `number` | `0` | A reverb send on the lane, 0–1 — a dry stem sits better with a little |
| `name` | `string` | `""` | The lane's name; empty names it after the stem |

---

## Input / Output

| | Shape |
|---|---|
| **Input** | `JSON` — a job manifest, `{ jobId }`, or `{}` for the last job |
| **Output** | `JSON` — a LaneSpec `{ role, name, representation: "steps" \| "notes" \| "audio", confidence, events, sound?, source?, warnings }`, or a list of them |

Notifications carry `status` and, when done, `lanes` — rows of `lane`, `mode`,
`confidence`, `events`, `warnings`.

---

## Notes

Needs the `music` extra on hkp-python. `poly-notes` needs Basic Pitch, which
installs only on Python 3.11 — hkp-python's README, "Music services", runs the
music services from an environment of their own. Without it, `poly-notes` passes
the stem on as audio and says why.

The instruments are simple synthesised samples, long enough that the highest,
longest note still lasts its length when pitched up — BeatBloc plays a note by
speeding its sample up, which shortens it.
