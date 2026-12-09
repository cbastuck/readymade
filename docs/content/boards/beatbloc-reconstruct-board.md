# BeatBloc Reconstruct

Turns a short recording into a BeatBloc piece you can open, play and edit.

## What it does

Drop a recording of 10 to 90 seconds. The board finds its tempo, where each bar
starts, its chords and its sections, separates it into drums, bass, vocals and
the rest, and packs a `.beatbloc` file: one BeatBloc box per section, the loop
the music suggests, and every stem written as a part you can edit — the drums as
steps playing one-shots cut from the recording, the bass, chords and lead as
notes, the vocals as phrases on whole bars. A part the board is not sure of
stays as audio, cut to play in tune. Open it in BeatBloc and every section and
every part is something you can move, mute, loop and build on.

What the board heard is on the first tab: the tempo, the key, the chords and a
table of the sections. If it heard half time, press **2×**; if Beat 1 landed
in the wrong place, move it. Pick a different loop or name the piece, and
**Pack again** writes a new file in a moment. **Save .beatbloc** downloads the
latest one.

The second tab shows each stem's level and what went into each lane, and lets
you choose how each stem is written: **Auto** transcribes it and keeps it as
audio when unsure, **Edit** always transcribes, **Audio** keeps it as it
sounds.

## How it works

Three runtimes, chained:

1. **Browser** — [File Source](../services/file-source.md) reads the file the
   picker hands it as bytes.
2. **hkp-python** — [Audio Analyze](../services/audio-analyze.md) makes the
   recording a job and reads it; [Stem Separate](../services/stem-separate.md)
   splits it with Demucs and reads the chords from the stems; a
   [Hold](../services/hold.md) keeps the job's id; a [Tracks](../services/tracks.md)
   runs one [Audio Transcribe](../services/audio-transcribe.md) per stem and
   reduces their parts with [BeatBloc Pack](../services/beatbloc-pack.md), which
   writes the piece.
3. **Browser** — a Hold keeps the latest piece, a Stopper ends the run there,
   and the **Save** button runs the second Hold and [Download](../services/download.md)
   from it.

The audio never travels between the services on hkp-python: they pass the job's
manifest, and the recording and its stems stay in hkp-python's music store.
That is what makes changing your mind cheap. **Pack again** processes the Hold,
which replays the job's id to BeatBloc Pack. A different tempo or Beat 1
analyses again from the stored recording, and Stem Separate finds its stems
already made. A stem whose transcription settings did not change is not
transcribed again either.

## What it needs

An hkp-python kept under the name `python`, with the music extra:

```bash
UV_PROJECT_ENVIRONMENT=.venv-music uv sync --locked --python 3.11 --extra music
HOST=127.0.0.1 UV_PROJECT_ENVIRONMENT=.venv-music uv run --locked --python 3.11 --extra music python -m hkp
```

The first run downloads the models — Beat This! (~80 MB) and Demucs
(~300 MB) — and separating a 40-second recording takes about 40 seconds on an
M1 Pro. hkp-python takes recordings up to 32 MB by default — about three
minutes of uncompressed stereo — and `HKP_MAX_RUNTIME_MESSAGE_BYTES` raises it.
