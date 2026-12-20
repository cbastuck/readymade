# Playing a Readymade instrument from a DAW

Status: planned 2026-12-20. Steps 1 and 2 are built, with the try-outs in a real
DAW still to be done by hand; steps 3–6 are open. The proof of concept works: the
BLANK plugin (a repository of its own, `cbastuck/blank`) streams an
`instrument` service hosted by hkp-rt into a DAW track, over HTTP, on one
machine (`boards/remote-instrument-demo-board.json`).

This plan takes that to something a person can make music with, and prepares it
for instruments running on a server.

**Status legend:** ☐ not started · ◐ in progress · ☑ done · ✎ needs design

---

## The goal

1. A track plays an instrument by **the address of its endpoint**. One
   instrument, one track.
2. The DAW decides the format and the time: sample rate, block, channels, tempo,
   position, time signature. The board says which instrument, nothing else.
3. A bounce is complete and correct, also faster than real time.
4. The DAW knows the real latency and compensates for it.
5. A DAW project opened years later still has its sound, and enough to set the
   instrument up again when its server is gone.

---

## Decisions

| | Decision |
| --- | --- |
| **No session management in Readymade** | A person points BLANK at the right address. Running many instruments with no window open is what a deployed board gives; nothing is built for it in the app |
| **First come, others refused** | An endpoint with a connection refuses the next one. It is freed by removing the plugin or the track, or by *Close connection* on the board |
| **The endpoint owns the connection** | `http-server-subservices` knows who is connected; `instrument` knows nothing about it |
| **Audio and MIDI over a WebSocket, the plugin UI over HTTPS** | An open socket is the one thing that says "occupied" and still does so behind a proxy. UI frames stay beside it so they never hold up audio |
| **TLS from the operating system** | BLANK uses the system's TLS and its trusted roots. No certificates are shipped |
| **The sound belongs to the DAW project** | The board holds a starting sound |
| **No server is assumed to last** | The project keeps the address, the sound and a description of the instrument |
| **Ports stay where they are** | A standalone hkp-rt already serves endpoints under `/hosted/<id>` and ignores `port`; the app still binds the port a board names. Nothing to migrate (`docs/content/concepts/mounts.md`) |
| **Audio Units are for development** | A hosted server will run instruments licensed for it, in a format its platform supports. Out of scope here |

---

## What is true today

- BLANK already sends `sampleRate`, `channels`, `frameCount` and the transport
  with every `/render`, and `instrument` adopts them. The same values in the
  board are only defaults, but they are reported as state, so a saved board
  records the last session's tempo and beat.
- A different sample rate reloads the plugin inside the first render request.
- BLANK's HTTP client is written on plain sockets and has no TLS at all; an
  `https://` address is refused while parsing.
- BLANK stores only address, block, buffer and enabled in the project. The sound
  is wherever the board's `presetState` was last captured.
- A coordinator keeps the board, not its live state. A sound edited in the
  plugin's UI on a deployed board is gone after a restart.

---

## Step 1 — Bouncing ◐

Built 2026-12-20. Open: the bounces in Logic and one VST3 host, by hand.

First, because it was broken, whatever the connection looks like.

The host says when it renders offline: VST3 passes `processMode == kOffline` in
`setupProcessing`, and the AU wrapper turns the AU offline property into the
same call.

**BLANK**

- Keep the process mode. Offline, `process()` **waits** for the frames it needs.
  Real time keeps today's behaviour. The no-blocking rule for the audio thread
  needs this one written exception.
- Wait *before* `render()` touches the buffer, not inside it. `render()` marks
  its counters as "being changed" and the worker spins until that ends, so
  waiting in there deadlocks both.
- Take large blocks in pieces. The fill target is capped at a 2048-frame host
  block; a host bouncing with 8192 would wait for audio nobody requests.
- Ask for a reset when a bounce starts, so no tail from playback leaks in.
- When the connection drops, wait for it to return, up to a limit (30 s). After
  that the rest is silent and BLANK shows a lasting error. A gap is never silent
  in both senses.

**hkp-rt**

- `offline` currently reloads the plugin, which costs time and the open editor.
  Switch `renderingOffline` on the loaded unit where the unit allows it, and
  reload with the sound kept where it does not.

**How fast a bounce can be.** The audio for a moment needs the MIDI up to that
moment, so the server can work at most one latency ahead. A bounce therefore
runs at about *latency ÷ round trip* times real time at best: 100 ms of latency
over a 30 ms round trip is about 3×. Locally the instrument itself is the limit.

**Done when**

- ☑ a bounce has no gaps, at host blocks from 32 to 8192 frames;
- ☑ two bounces of a deterministic instrument are identical;
- ☑ a bounce lines up with the played track, through a tempo change and a loop.
  The transport sent before was extrapolated from the latest block; if this
  fails, send the transport of each host block instead. It did fail, see below;
- ☑ a server stopped mid-bounce ends in an error, not a hang;
- ☐ tried in Logic and one VST3 host. Whether each one announces a bounce as
  offline is to be checked, not assumed.

The first four are checked with BLANK's `framework/tests/run.sh`, which plays
host to the client, and against hkp-rt with Apple's DLSMusicDevice.

**What building it showed**

- **Extrapolating the transport failed**, in playback too: audio is asked for
  about one latency behind the latest block, so right after a jump or a tempo
  change it was given the new position with the old time. BLANK now sends the
  transport at the start of a request and every change inside it
  (`transportChanges`), in both modes.
- **Two bounces are only the same if the requests are.** An instrument may sound
  a little different when asked in other portions, so offline the request size is
  fixed and a request waits until the host has described all of its time.
- **An Audio Unit's reset is not always silence.** DLSMusicDevice keeps a faint
  tail, so offline a reset also allocates the render resources again.
- **`renderingOffline` is switched by allocating the render resources again**, as
  Apple asks. That keeps the unit and its editor. The plugin is loaded again only
  if that fails.
- **The process mode of `setupProcessing` is not enough.** The SDK's AU wrapper
  always says real time there when it initializes, also when the host already
  renders offline. BLANK also looks at the mode that comes with each block.
- **The block size of a bounce does not change the latency.** It stays the one the
  host compensated for while playing. The exception is an AU host that initializes
  the plugin again with larger blocks: BLANK cannot tell that from new playback
  settings, so the latency changes and the host has to ask for it again (step 2).

---

## Step 2 — Latency ◐

Built 2026-12-20. Open: the click in Logic and one VST3 host, by hand.

Yes, this is possible. What is reported:

```
BLANK's safety buffer + one request block + two host blocks + the hosted plugin's latency
```

The network is **not added**. Its time varies, and a host needs a constant. The
safety buffer is what absorbs it: it has to be larger than the round trip plus
its jitter, and is the number that gets reported.

- `instrument` already knows its plugin's latency and reports it in its state.
  It goes into the answer to `format` (step 3).
- BLANK adds it and tells the host with `restartComponent(kLatencyChanged)`,
  from the controller. The status the processor already broadcasts carries
  `latencySamples`.
- Report a change only on connect, on a different hosted plugin and on a changed
  buffer setting, never because the network got slower. Hosts may interrupt
  playback to apply it.
- On connect, measure the round trip and suggest a buffer size.

**What this does not fix:** playback lines up exactly, but a note played live is
still heard that much later. BLANK shows the total in milliseconds.

**Done when** a click played by the instrument lines up with a click on another
track to the sample, with a hosted plugin that has latency of its own.

- ☑ in hosts of our own: the client against a fake instrument, the built Audio
  Unit in `run-au.sh`, and `instrument` with an Audio Unit made for the test,
  which plays a click 10 ms late and says so;
- ☐ in Logic and one VST3 host.

**What building it showed**

- **`format` goes over HTTP until step 3**, as `POST /format` on the instrument,
  with the body and the answer planned for the message. Step 3 only has to move it
  to the socket. The body has no `maxFrames`: the instrument takes any size.
- **The SDK's AU wrapper does not tell the host.** It uses a call that only
  delivers parameter changes, so an Audio Unit host never heard of a new latency.
  BLANK patches that (`vst3sdk-auwrapper-latency.patch`).
- **The same patch lets the wrapper set up for offline** when the host had said so
  before initializing. Larger blocks for a bounce no longer change the latency
  there. A host that initializes first and says offline afterwards still changes
  it, and has to ask again.
- **The host is told once per value**, never during a bounce, and not at all when
  it asked by itself in between.
- **A buffer of one round trip is not enough, it takes two.** Only one request is
  under way at a time: while it is, the host plays for another round trip, and only
  the request after it brings that back. The suggestion counts with two. Step 3
  sends requests before earlier answers arrived, which brings it down to about one,
  so the suggestion (`suggestedBufferMs`) has to change with it.
- **Another plugin on the board is noticed by asking again every second**, only
  while playing in real time and only where the buffer has room for it. Step 3 can
  drop that and let the instrument say so over the socket.
- **A plugin that changes its own latency while connected** (oversampling switched
  on) is not reported before the next connect, as planned above. Whether it should
  be is an open question.

**For step 3**

- BLANK connects only once the host processes audio, so the plugin's latency is
  unknown until then. A project that is opened and bounced at once bounces without
  it. Connecting as soon as the plugin is there would fix it, and so would keeping
  the last latency in the project (step 5).
- A request never asks for more than 16 request blocks, 85 ms with the default of
  256 frames. Over a longer round trip no buffer is large enough, only a larger
  block.

---

## Step 3 — The connection ☐

### In the endpoint (`http-server-subservices`, hkp-rt)

```json
"connection": { "path": "/connect", "exclusive": true }
```

A WebSocket opened there is the connection. Every message runs the `onRequest`
pipeline as a request does today, and the answers go back on the socket in
order. `instrument` accepts the same JSON as now. `peer-server` already does an
upgrade on a mount and is the example to follow.

Without `connection` nothing changes, and the HTTP routes stay for the browser
demo and the plugin UI. While a connection exists, `/render` over HTTP is
refused, otherwise a second caller still moves the instrument on.

| Message | Direction | |
| --- | --- | --- |
| `connect` `{ label, key? }` | BLANK → | who is asking, e.g. "Logic – Track 3" |
| `connected` `{ key }` | → BLANK | or closed with *in use by "Track 3"* |
| `format` `{ sampleRate, channels, maxFrames, offline }` | BLANK → | answered with plugin name and latency |
| `render` `{ frameCount, transport, midi, reset? }` | BLANK → | answered with one binary frame of float32 |
| `bye` | BLANK → | frees the endpoint at once |

Messages may be sent before earlier answers arrived, so a round trip no longer
limits every request.

### Staying connected: the key

The server draws a key on `connect`. It exists for one purpose, getting back in
after the network dropped:

- **Dropped, without `bye`:** the endpoint stays reserved for the key for 30 s.
  BLANK reconnects with it and nobody has to do anything.
- **The old socket still looks open:** normal after a Wi-Fi change. For the right
  key the server pings the old one; no answer in 2 s and the new one replaces it.
  If it answers, the new one is refused.
- **`bye`, or Close connection:** the key is void.

**The key is not saved in the project.** Duplicating a track copies what the
plugin saves, so a saved key would let the copy pass for the original. Nothing
is lost: closing a project sends `bye`, so opening it finds the endpoint free.
After a DAW crash the wait is 30 s at most.

### In BLANK

- Stay connected while the DAW has the plugin deactivated; it disconnects today,
  which would free the endpoint for somebody else.
- Refused, or closed from the board: stay disconnected until the person clicks
  Connect. Saved that way, so a duplicated track does not race the original when
  the project opens.
- Any other loss: reconnect by itself.

### TLS

`wss://` and `https://` through the operating system, which brings the trusted
roots and certificate checks: Network.framework on macOS, WinHTTP on Windows,
behind one small interface that the audio and UI clients share.

hkp-rt keeps speaking plain HTTP behind a proxy that ends TLS
(`HKP_EXTERNAL_URL`). Plain `http://` stays allowed in BLANK for this machine and
private addresses, which is how the app is reached, and is refused for anything
public.

**Done when** a second track is refused by name; pulling the network for 10 s
recovers alone; Close connection stays closed; a duplicated track does not
disturb the first; a certificate that is expired or for another host is refused;
and all of it passes through a TLS proxy.

---

## Step 4 — The board ☐

- The instrument's state in the board becomes `pluginFormat`, `pluginId` and an
  optional `presetState`.
- `sampleRate`, `blockSize`, `channels`, `offline` and `transport` stay as
  configuration for boards that render by themselves
  (`instrument-demo-board.json`). What a connection sets is **live**: reported
  separately from the configuration and never saved.
- A new board, `daw-instrument-board.json`: endpoint and instrument, no clock, no
  audio output. Its facade shows the address to copy, who is connected, the
  format and tempo the DAW sent, the plugin's UI and **Close connection**.
- `remote-instrument-demo-board.json` stays the browser-played demo. Its client
  sends the format with its requests, as BLANK does, instead of relying on the
  instrument's state.

Documentation: `services/instrument.md`, `services/http.md`, a page for the board.

---

## Step 5 — The sound in the project ☐

- On `connect`, BLANK sends the sound it has for that `pluginId`. It wins over the
  board's. A new BLANK has none and takes the board's.
- A DAW saves at any moment and cannot wait for a network, so BLANK always holds
  the latest sound. It asks over HTTPS, beside the audio, "anything newer than
  revision *n*?" after UI input and every few seconds.
- The instrument counts a revision up when its sound may have changed. Reading a
  plugin's state must not hold the render lock.
- When the sound changed, BLANK marks the project as modified.
- A sound can be megabytes. It must not go through `RemoteConfigData`, which is a
  fixed-size value copied on the audio thread.

Projects saved by today's BLANK have to keep opening: the state version goes up,
and version 2 is still read.

**Done when** a sound edited in the plugin's UI survives saving, quitting the
DAW, restarting the server and opening the project again.

---

## Step 6 — When the server is gone ✎

Servers come and go: somebody on a subscription leaves and returns, and that is
wanted. So the project holds three things:

| | |
| --- | --- |
| the address | tried first, used if something answers |
| the sound | step 5 |
| a **description** | a small board document that sets the same instrument up again |

**Decided 2026-12-20:** a description of the instrument's own runtime is enough; the
whole board does not have to come back. The endpoint builds the description from its own runtime and
BLANK fetches it once connected: board name, runtime, the endpoint and its
pipeline as configured. No sound, since that travels separately, and no live
values. Credentials are references in a board anyway. A facade or other runtimes
are not in it: hkp-rt sees only its own runtime, and the sound does not need them.

**Setting it up again, first version:** nothing answers at the address, so BLANK
offers *Open in Readymade*. That opens the description through the playground's
existing `?fromLink=`, the person deploys it with the existing dialog, and pastes
the new address into BLANK. The runtime names a `remote`, and a name the client
does not know is already asked about on opening. This needs almost nothing new
in Readymade.

An instrument the new server does not have stays an error that names it. BLANK
does not look for a substitute.

---

## Later: hosting, and how a board is deployed ✎

Not part of this work. Recorded because steps 1–6 must not block it.

- **The deployment mode.** Can BLANK deploy the description by itself, which
  needs a login in BLANK or a permission it can keep? Does an instrument start
  when its track connects and stop when idle? Who pays for one left running?
- **Routing.** An address should outlive the machine behind it: one public
  hostname in front, a shared mount secret. An address is derived from board
  name, runtime id and mount name, so renaming one changes it.
- **Several customers on one hkp-rt.** It has one tenant. Two customers deploying
  a board of the same name collide, and with a ready-made instrument board they
  all have the same name.
- **One process per instrument.** Today they share one, so a crash in one plugin
  stops everybody's.
- **hkp-rt behind a connection-reusing proxy** needs a fix before it serves more
  than one endpoint publicly. Details are in the private findings
  (`private-plans/SECURITY-OPEN-FINDINGS.md`).
- **Bandwidth:** about 3 Mbit/s per stereo track at 48 kHz.

---

## Open questions

1. Is 30 s the right time to keep an endpoint reserved after a drop?
2. May a member of a shared board close a connection, or only its owner?
   Recommended: only the owner.
3. A plugin changes its own latency while connected: tell the DAW at once, which may
   interrupt playback, or at the next connect as now?
   Recommended: at once. It is rare, and until then the track is late.
