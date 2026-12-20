# DAW Instrument

An instrument that runs in Readymade, played from a track in your DAW. The board
gives it an address; the track plays whatever answers there.

## What it does

The board shows an address. Put the BLANK plugin on a track, enter the address
and click *Connect*. From then on the track's notes go to the instrument and its
audio comes back into the track, lined up with the others, also in a bounce.

While a track is connected, the board shows its name and what the DAW plays with:
sample rate, channels, tempo and time signature. Those values stay on screen after
the track has gone, until the next one brings its own. The instrument's own window
is beside them, so its sound can be edited here. The track takes the edited sound
over and saves it with the DAW's project.

**Close connection** sends the track away. It stays silent until somebody clicks
*Connect* in BLANK again.

## How it works

Two runtimes, and the sound only touches one of them.

### hkp-rt

1. [http-server-subservices](../services/http.md#a-connection-one-client-at-a-time)
   declares a `connection`. BLANK opens a WebSocket there and has the endpoint to
   itself: a second track is refused and told who is connected.
   - [Instrument](../services/instrument.md#playing-it-from-a-daw) in `onRequest`
     answers every message with the next piece of audio. The board only says which
     instrument. Sample rate, channels and tempo come with each message.
2. **End Of Chain**, a [Stopper](../services/stopper.md). The audio has already
   gone back to the DAW. Without the Stopper every block would also be sent to the
   browser.

There is no clock and no audio output: the DAW asks, and the DAW plays.

### Browser

**Remote Plugin UI** shows the instrument's window and passes clicks and keys on
to it. It goes through the same endpoint, which keeps answering under `/ui` while
a track is connected.

While a track is connected, the picture is live only while BLANK's *Plugin UI* tab
is open, because capturing it costs more than playing. **Live UI** starts it here
[whatever BLANK shows](../services/instrument.md#remote-plugin-ui).

## Before you run it

- It needs the Readymade app on macOS, and BLANK in the DAW. DAW and app can be on
  different machines in one network.
- It starts with Apple's DLSMusicDevice, which every Mac has. Open the board's
  services and choose another one in the Instrument panel, inside the endpoint.
- The address uses port 8893. If something else has that port, change it in the
  endpoint.
- The sound belongs to the DAW's project. Saving the board does not save it: the
  board keeps the `presetState` it starts with, which only a new track takes.

[Remote Instrument](../services/instrument.md#demo-boards) plays an instrument the
same way from the browser, without a DAW.
