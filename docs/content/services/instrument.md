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

Passes with **no MIDI input** (empty input or transport-only updates) still render a full audio block and advance `live.transport.beat` when `playing` is true — supporting self-generating instruments, arpeggiators, step sequencers, and note release tails.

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
| `offline` | `boolean` | `false` | Tells the plugin that nobody is waiting for its audio in real time, so it may take longer and sound better. Changing it keeps the loaded plugin, its sound and its open editor |
| `transport` | `object` | `{ bpm: 120, beat: 0, playing: false, numerator: 4, denominator: 4 }` | Host musical context exposed to the plugin |
| `presetState` | `string` | `""` | The sound the board starts with: base64-encoded native preset bytes (`.aupreset` XML plist for AU). Editing the plugin does not change it, `capturePreset` does |

These are what the board says. A caller may say otherwise for `sampleRate`, `channels`, `offline` and `transport`, see [below](#input--output); the configuration stays as it is.

One-shot configure actions:
- `{ "rescan": true }` — re-scan installed plugins and refresh `availablePlugins`
- `{ "reset": true }` — silence held notes/tails and drop queued MIDI. With `offline` on, the plugin also sets up its rendering again, because some plugins keep a faint tail through a reset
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
- **JSON object**: `{ "midi"?: ..., "transport"?: { "bpm"?, "beat"?, "playing"?, "numerator"?, "denominator"? }, "transportChanges"?: [{ "frame", "bpm"?, "beat"?, ... }], "blockSize"?: number, "frameCount"?: number, "sampleRate"?: number, "channels"?: 1 | 2, "offline"?: boolean, "reset"?: boolean, "render"?: boolean }`
- **`MixedData`**: `meta` JSON for `transport` / `blockSize` / `frameCount` + `binary` raw MIDI bytes
- **HTTP request envelope** (from `http-server-subservices`): automatically unwrapped (`body` plus optional query parameters `bpm`, `beat`, `playing`, `numerator`, `denominator`, `blockSize`, `frameCount`, `sampleRate`, `channels`, `offline`, `reset`, `render`).

`sampleRate`, `channels`, `offline` and `transport` stay as the last caller set them, until the next one or a change of the configuration says otherwise. A new `sampleRate` loads the plugin again with its sound kept, which can take seconds.

What the instrument is being played with is in the state as `live`, apart from the configuration: `{ "sampleRate", "channels", "offline", "transport" }`. It is there once somebody has played it, is sent to panels and facades when it changes (not for `beat`, and at most four times a second), and is [never saved](../board-json.md#state-is-a-report-not-a-form) with the board.

`transport` holds at the first frame of the block. Where the tempo changes or a loop starts over inside it, `transportChanges` says at which frame and how it goes on; whatever an entry leaves out stays as it was. This lets one request cover several blocks of a DAW.

### Remote hosting over HTTP

Place `instrument` inside `http-server-subservices` (`onRequest`):
- `POST /render` (JSON or `application/octet-stream` raw MIDI, or empty body for transport-only ticks) drains any queued MIDI, renders one block of `blockSize` frames, and responds with `200 OK` `application/octet-stream` carrying interleaved float32 PCM samples.
- `POST /midi` (or any payload with `"render": false`) queues raw MIDI events for the next rendered block and answers `{ "queued": N, "pending": M }` without advancing audio time or emitting an extra audio block.
- `POST /format` with `{ "sampleRate"?, "channels"?, "offline"? }` sets what the caller plays with and answers `{ pluginFormat, pluginId, pluginName, pluginVendor, latency, sound }`. `latency` is how many frames late the plugin plays at that sample rate, as it says itself. `sound` is a number that is another one when the plugin's sound may have changed: after something was done in its window or to a parameter, or when the board set another one. Playing it does not count. No audio time passes, so a caller may ask between two blocks. Without a loaded plugin the answer is `{ "error": … }`.
- `GET /ui/sound` hands out the sound as `{ pluginFormat, pluginId, sound, state }`, with `state` in base64 as in `presetState`. Rendering goes on meanwhile. Like the plugin's window it is there for everybody who has the address.
- `POST /sound` with `{ pluginFormat, pluginId, state, sampleRate?, channels?, offline? }` gives the plugin a sound and answers `{ pluginFormat, pluginId, applied, sound, error? }`. A sound of another plugin is not applied. The board's `presetState` stays as it is.
- On the caller side, pipe `http-client` into `audio-output` with `stream: true`, matching `sampleRate` and `channels` (`1` or `2`), for gapless Web Audio playback.
- Every `/render` response carries the whole block rendered for that request, also when several callers render at once. They share one plugin, though: each request moves it on by a block, so two callers streaming at the same time each hear only part of what it plays. Give each caller an `instrument` of its own, or let only one in with a [`connection`](./http.md#a-connection-one-client-at-a-time) on the endpoint.

### Playing it from a DAW

The BLANK plugin streams an instrument into a DAW track. One track has the instrument to itself, so the endpoint has to declare a [`connection`](./http.md#a-connection-one-client-at-a-time):

```json
"connection": { "path": "/connect", "exclusive": true }
```

In BLANK, enter the endpoint's address without `/connect` and click *Connect*. It sends the DAW's sample rate, tempo and position with every request, so nothing of that has to be set on the board: `pluginFormat`, `pluginId` and perhaps a `presetState` to start with are all the instrument needs. `daw-instrument-board.json` is a board for this.

**Being connected.** The endpoint's panel on the board names the DAW and the track, as far as the DAW tells BLANK.

- A second track at the same address is refused, and BLANK says who has the instrument. That also goes for a duplicated track: the first one plays on.
- BLANK stays connected while the track is silent or the DAW is stopped. Removing the plugin or closing the project frees the instrument at once.
- After a network failure BLANK reconnects by itself. The instrument is kept for it for 30 seconds.
- *Close connection* in the endpoint's panel ends it from the board. After that, and after being refused, BLANK stays disconnected until you click *Connect*, also when the project is opened again.
- While BLANK is connected, the endpoint answers nobody else's `/render`, so a browser that plays the same instrument falls silent.

**The sound.** It is saved with the DAW's project, so it does not depend on the server or the board.

- A new BLANK takes the sound it finds. From then on the project has its own: when BLANK connects, the instrument gets the project's sound before the first note, whatever the board starts with.
- Edit it in the plugin's window, in BLANK or on the board. BLANK fetches the new one within a second or two, more for a large sound on a slow network, and tells the DAW that the project has changed. Wait for that before you save: the *Status* tab shows that there is a sound and how large it is, not which edit it is of.
- The project keeps a sound for each of the last four plugins it was connected to, so a wrong address does not cost you one.
- Undo in the DAW may bring an earlier sound back, if the DAW sets a plugin's whole state for that.
- Sounds up to 32 MB can be kept. If one is larger, or the instrument does not take it, the *Status* tab says so.
- Changes that come as MIDI from the track are not edits, as they are in the project already.

**Addresses.** A server on the internet needs `https://`, with a certificate the operating system trusts for that name. `http://` works for this machine and for private networks, which is how the app's own runtime is reached. hkp-rt itself has no TLS: put a proxy in front that passes WebSockets on, and set `HKP_EXTERNAL_URL`.

**Latency.** A note needs time to get to the instrument and back. BLANK tells the DAW how long, and the DAW plays the track that much earlier, so it lines up with the others to the sample. It is the sum of BLANK's buffer, one request block, two blocks of the DAW and the latency of the hosted plugin. The *Status* tab shows it in milliseconds.

- It does not change when the network gets slower, because a DAW may interrupt playback to take another value. BLANK reports a new one after connecting, for another plugin or sample rate, and for other settings.
- A plugin can also change its own latency, for instance when its oversampling is switched on. BLANK notices within about a second and tells the DAW, which may interrupt playback for a moment.
- A note played live is heard that much later, whatever the DAW does. A smaller buffer is the way to shorten it.

The buffer has to be larger than the longest round trip, or there are gaps. BLANK watches the connection for three seconds and then suggests a buffer on the *Status* tab if another one fits better.

BLANK connects as soon as the DAW loads it, so the DAW knows the latency before the first playback. Wait until BLANK says *Connected* before you bounce a project you have just opened.

**Bouncing.** When the DAW says that it renders offline, BLANK waits for the audio instead of filling in silence, and sends `offline: true`. It begins every bounce with a `reset`, so what was played before does not get into the file, and it asks in requests of one fixed size, so that an instrument that plays the same thing twice also gives the same file twice.

How fast that is depends on the network: the audio for a moment needs the MIDI up to that moment, so BLANK can be ahead by its latency at most. That makes about *latency ÷ round trip* times real time, e.g. 3× with 100 ms of latency and a 30 ms round trip. On one machine the instrument is the limit. A larger buffer in BLANK makes bounces over a network faster.

When the connection is lost, BLANK waits up to 30 s for it. After that the rest of the bounce is silent, and BLANK's *Status* tab says so until the next one. A server that was restarted in between has forgotten the notes it was holding, so BLANK also says when the connection was lost and came back.

*Host renders* on the same tab shows what the DAW says. A DAW that bounces without saying *Offline* is treated like playback, and the bounce can have gaps: bounce in real time then.

### Remote plugin UI

The same `http-server-subservices` endpoint also exposes the hosted Audio Unit's UI offscreen (no macOS Screen Recording permission required; UI operations never hold the audio render lock):
- `GET /ui` (or `/ui/info`) — opens the plugin's editor offscreen (AUv2 custom Cocoa UI, `AUGenericView` fallback, or AUv3 view controller) and returns `{ hasEditor, open, width, height, pluginName, parameters }`.
- `GET /ui/frame?format=jpeg|png&quality=0.8` — captures and returns an encoded frame (`image/jpeg` or `image/png`) with `X-UI-Width` and `X-UI-Height` headers.
- `POST /ui/input` — forwards pointer, drag, scroll, and keyboard events (`mouseDown`, `mouseUp`, `mouseMove`, `click`, `doubleClick`, `rightClick`, `drag`, `scroll`, `keyDown`, `keyUp`) in top-left editor coordinates. Pop-up and context menus open inside the editor, so they are part of the frames and are used with the same events.
- `GET /ui/parameters` & `POST /ui/parameter` — inspects and sets parameters directly on the Audio Unit's `AUParameterTree` (`{ address, value }`).
- `POST /ui/close` — detaches and closes the offscreen editor window.

Use the browser `Remote Plugin UI` service (`hookup.to/service/remote-plugin-ui`) pointed at `hkp-mount://<runtime>/<endpoint>` (or the direct endpoint URL) to view and interact with the remote plugin UI and its parameter sliders in real time.

Capturing the window costs the runtime far more than playing does. So while BLANK is connected, the board captures it only while BLANK shows it too:

- It stops when you leave BLANK's *Plugin UI* tab or close BLANK's window, and starts again when you open the tab. BLANK connects without showing it, so it stops then as well.
- **Pause UI** / **Live UI** on the board does the same by hand, until BLANK's tab is opened or left the next time. Use it to edit the sound on the board.
- When BLANK disconnects, the picture stays as it is.
- The board saves only what was chosen with the button. A BLANK that is too old to say what it shows leaves everything to the button.

## Demo boards

- `instrument-demo-board.json` — play notes on Apple's built-in `DLSMusicDevice` hosted on `hkp-rt` and hear each rendered block in the browser.
- `daw-instrument-board.json` — [an instrument for a track in a DAW](../boards/daw-instrument-board.md): its address, who is connected, and its window.
- `remote-instrument-demo-board.json` — host an Audio Unit instrument behind `http-server-subservices` and stream rendered stereo float32 PCM blocks back to a browser `audio-output` (`stream: true`). Its endpoint also takes the connection of a DAW.

## See also

- [Audio Encode](./audio-encode.md) — encode the rendered `FloatRingBuffer` to WAV or streaming MP3
