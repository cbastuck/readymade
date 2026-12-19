# Instrument

Hosts a locally installed audio instrument plugin on `hkp-rt`, feeds it raw MIDI and host transport state, and emits each rendered audio block as a `FloatRingBuffer`.

---

## Available in

| Runtime | Service ID |
|---|---|
| C++ (hkp-rt, macOS) | `instrument` |

---

## What it does

Scans Audio Unit instruments (`kAudioUnitType_MusicDevice`) installed on the host machine and instantiates one for rendering. On every `process()` pass, it schedules any incoming raw MIDI messages onto the plugin, supplies the current musical transport (`bpm`, `beat`, `playing`, time signature), renders one block of `blockSize` frames, and emits the resulting float32 audio in a `FloatRingBuffer`.

Passes with **no MIDI input** (empty input or transport-only updates) still render a full audio block and advance `transport.beat` when `playing` is true — supporting self-generating instruments, arpeggiators, step sequencers, and note release tails.

Compiled in on macOS desktop builds with `HKP_PLUGINS_ENABLED=ON` (default on macOS; no third-party dependencies).

While a plugin is loaded, the service tells macOS that its host is doing latency-critical work, so blocks keep arriving on time when the app is in the background and another app (a DAW, for instance) is playing the instrument. It ends when the plugin is unloaded: set `pluginId` to `""`, remove the service or close the board. A board without a loaded instrument is throttled in the background like any other app, and a loaded instrument does not stop an unattended Mac from going to sleep.

## Configuration

| Property | Type | Default | Description |
|---|---|---|---|
| `pluginFormat` | `"au"` | `"au"` | Plugin format (AU on macOS; VST3 planned) |
| `pluginId` | `string` | `""` | Plugin identifier, e.g. `"aumu dls  appl"` for Apple DLSMusicDevice |
| `sampleRate` | `number` | `44100` | Render sample rate in Hz (`8000`–`384000`) |
| `blockSize` | `number` | `512` | Number of frames rendered per `process()` call |
| `channels` | `1 \| 2` | `1` | Output layout in `FloatRingBuffer`: `1` (mono downmix) or `2` (interleaved stereo L/R) |
| `offline` | `boolean` | `false` | Hint to the plugin for offline rendering |
| `transport` | `object` | `{ bpm: 120, beat: 0, playing: false, numerator: 4, denominator: 4 }` | Host musical context exposed to the plugin |
| `presetState` | `string` | `""` | Base64-encoded native preset bytes (`.aupreset` XML plist for AU) |

One-shot configure actions:
- `{ "rescan": true }` — re-scan installed plugins and refresh `availablePlugins`
- `{ "reset": true }` — silence held notes/tails and drop queued MIDI
- `{ "capturePreset": true }` — capture the loaded plugin's current preset into `presetState`

## Input / Output

| | Shape |
|---|---|
| **Input** | Raw MIDI (`BinaryData`, JSON, hex string, or `MixedData`) + optional `transport` update, or empty / `Undefined` to render the next block |
| **Output** | `FloatRingBuffer` carrying `frames * channels` float32 samples |

Accepted raw MIDI inputs:
- **`BinaryData`**: raw MIDI byte stream (1/2/3-byte channel/system messages, running status, real-time bytes, SysEx)
- **JSON byte array**: `[144, 60, 100]` or array of messages `[[144, 60, 100], [144, 64, 100]]`
- **Timed JSON events**: `[{ "frame": 0, "bytes": [144, 60, 100] }, { "frame": 256, "bytes": "80 3C 00" }]`
- **JSON object**: `{ "midi"?: ..., "transport"?: { "bpm"?, "beat"?, "playing"?, "numerator"?, "denominator"? }, "blockSize"?: number, "frameCount"?: number, "reset"?: boolean, "render"?: boolean }`
- **`MixedData`**: `meta` JSON for `transport` / `blockSize` / `frameCount` + `binary` raw MIDI bytes
- **HTTP request envelope** (from `http-server-subservices`): automatically unwrapped (`body` plus optional query parameters `bpm`, `beat`, `playing`, `numerator`, `denominator`, `blockSize`, `frameCount`, `reset`, `render`).

### Remote hosting over HTTP

Place `instrument` inside `http-server-subservices` (`onRequest`):
- `POST /render` (JSON or `application/octet-stream` raw MIDI, or empty body for transport-only ticks) drains any queued MIDI, renders one block of `blockSize` frames, and responds with `200 OK` `application/octet-stream` carrying interleaved float32 PCM samples.
- `POST /midi` (or any payload with `"render": false`) queues raw MIDI events for the next rendered block and answers `{ "queued": N, "pending": M }` without advancing audio time or emitting an extra audio block.
- On the caller side, pipe `http-client` into `audio-output` with `stream: true`, matching `sampleRate` and `channels` (`1` or `2`), for gapless Web Audio playback.
- Every `/render` response carries the whole block rendered for that request, also when several callers render at once. They share one plugin, though: each request moves it on by a block, so two callers streaming at the same time each hear only part of what it plays. Stop the board's own stream while a DAW is playing the instrument, or give each caller an `instrument` of its own.

### Remote plugin UI

The same `http-server-subservices` endpoint also exposes the hosted Audio Unit's UI offscreen (no macOS Screen Recording permission required; UI operations never hold the audio render lock):
- `GET /ui` (or `/ui/info`) — opens the plugin's editor offscreen (AUv2 custom Cocoa UI, `AUGenericView` fallback, or AUv3 view controller) and returns `{ hasEditor, open, width, height, pluginName, parameters }`.
- `GET /ui/frame?format=jpeg|png&quality=0.8` — captures and returns an encoded frame (`image/jpeg` or `image/png`) with `X-UI-Width` and `X-UI-Height` headers.
- `POST /ui/input` — forwards pointer, drag, scroll, and keyboard events (`mouseDown`, `mouseUp`, `mouseMove`, `click`, `doubleClick`, `rightClick`, `drag`, `scroll`, `keyDown`, `keyUp`) in top-left editor coordinates.
- `GET /ui/parameters` & `POST /ui/parameter` — inspects and sets parameters directly on the Audio Unit's `AUParameterTree` (`{ address, value }`).
- `POST /ui/close` — detaches and closes the offscreen editor window.

Use the browser `Remote Plugin UI` service (`hookup.to/service/remote-plugin-ui`) pointed at `hkp-mount://<runtime>/<endpoint>` (or the direct endpoint URL) to view and interact with the remote plugin UI and its parameter sliders in real time.

## Demo boards

- `instrument-demo-board.json` — play notes on Apple's built-in `DLSMusicDevice` hosted on `hkp-rt` and hear each rendered block in the browser.
- `remote-instrument-demo-board.json` — host an Audio Unit instrument behind `http-server-subservices` and stream rendered stereo float32 PCM blocks back to a browser `audio-output` (`stream: true`).

## See also

- [Audio Encode](./audio-encode.md) — encode the rendered `FloatRingBuffer` to WAV or streaming MP3
