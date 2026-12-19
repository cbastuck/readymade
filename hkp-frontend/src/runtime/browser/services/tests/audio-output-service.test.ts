import { beforeEach, describe, expect, it, vi } from "vitest";

import AudioOutputDescriptor, {
  extractFloat32Pcm,
} from "../AudioOutput";

type StartedSource = {
  buffer: {
    numberOfChannels: number;
    length: number;
    sampleRate: number;
    duration: number;
    channels: Float32Array[];
    getChannelData: (ch: number) => Float32Array;
  } | null;
  startedAt: number | undefined;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  onended: (() => void) | null;
};

class FakeAudioContext {
  currentTime = 1.0;
  state: AudioContextState = "running";
  destination = {};
  started: StartedSource[] = [];
  resume = vi.fn().mockResolvedValue(undefined);
  close = vi.fn().mockResolvedValue(undefined);

  createAnalyser() {
    return {
      minDecibels: -90,
      maxDecibels: -10,
      smoothingTimeConstant: 0.85,
      fftSize: 256,
      frequencyBinCount: 128,
      connect: vi.fn(),
      getByteFrequencyData: vi.fn(),
    };
  }

  createBuffer(numberOfChannels: number, length: number, sampleRate: number) {
    const channels = Array.from(
      { length: numberOfChannels },
      () => new Float32Array(length),
    );
    return {
      numberOfChannels,
      length,
      sampleRate,
      duration: length / sampleRate,
      channels,
      getChannelData: (ch: number) => channels[ch],
    };
  }

  createBufferSource() {
    const src: StartedSource = {
      buffer: null,
      startedAt: undefined,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn((when?: number) => {
        src.startedAt = when;
      }),
      onended: null,
    };
    this.started.push(src);
    return src;
  }
}

let fakeCtx: FakeAudioContext;

beforeEach(() => {
  fakeCtx = new FakeAudioContext();
  vi.stubGlobal(
    "AudioContext",
    vi.fn(function () {
      return fakeCtx;
    }),
  );
});

function createAudioOutput() {
  const app = {
    notify: vi.fn(),
    next: vi.fn(),
    sendAction: vi.fn(),
  };
  const svc = AudioOutputDescriptor.create(
    app as any,
    "test-board",
    {} as any,
    "audio-out",
  );
  return { svc: svc as any, app };
}

function floatsToUint8(values: number[]): Uint8Array {
  const f32 = new Float32Array(values);
  return new Uint8Array(f32.buffer.slice(0));
}

describe("extractFloat32Pcm", () => {
  it("extracts raw float32 samples from HTTP binary response envelopes", () => {
    const bytes = floatsToUint8([0.25, -0.5, 0.75, -1.0]);
    const extracted = extractFloat32Pcm({
      meta: { status: 200, contentType: "application/octet-stream" },
      binary: bytes,
    });
    expect(extracted).not.toBeNull();
    expect(Array.from(extracted!)).toEqual([0.25, -0.5, 0.75, -1.0]);
  });

  it("handles unaligned Uint8Array views safely", () => {
    const raw = floatsToUint8([0.5, -0.25]);
    const padded = new Uint8Array(raw.byteLength + 1);
    padded.set(raw, 1);
    const unaligned = padded.subarray(1);
    expect(unaligned.byteOffset % 4).toBe(1);

    const extracted = extractFloat32Pcm(unaligned);
    expect(extracted).not.toBeNull();
    expect(Array.from(extracted!)).toEqual([0.5, -0.25]);
  });
});

describe("AudioOutput streaming PCM playback", () => {
  it("deinterleaves stereo float32 PCM from an HTTP response envelope", async () => {
    const { svc } = createAudioOutput();
    svc.configure({ sampleRate: 44100, channels: 2, stream: false });

    const binary = floatsToUint8([0.1, -0.1, 0.2, -0.2, 0.3, -0.3]);
    await svc.process({
      meta: { status: 200, contentType: "application/octet-stream" },
      binary,
    });

    expect(fakeCtx.started).toHaveLength(1);
    const buf = fakeCtx.started[0].buffer!;
    expect(buf.numberOfChannels).toBe(2);
    expect(buf.length).toBe(3);
    expect(buf.sampleRate).toBe(44100);
    expect(buf.channels[0][0]).toBeCloseTo(0.1);
    expect(buf.channels[0][1]).toBeCloseTo(0.2);
    expect(buf.channels[0][2]).toBeCloseTo(0.3);
    expect(buf.channels[1][0]).toBeCloseTo(-0.1);
    expect(buf.channels[1][1]).toBeCloseTo(-0.2);
    expect(buf.channels[1][2]).toBeCloseTo(-0.3);
  });

  it("schedules consecutive blocks gaplessly in stream mode and recovers after underrun", async () => {
    const { svc } = createAudioOutput();
    svc.configure({ sampleRate: 1000, channels: 1, stream: true, bufferMs: 100 });

    // Each block is 100 samples at 1000 Hz = 0.1s duration.
    const block = floatsToUint8(Array(100).fill(0.25));
    const envelope = { meta: { status: 200 }, binary: block };

    fakeCtx.currentTime = 1.0;
    await svc.process(envelope);
    await svc.process(envelope);
    await svc.process(envelope);

    expect(fakeCtx.started).toHaveLength(3);
    expect(fakeCtx.started[0].startedAt).toBeCloseTo(1.1, 5);
    expect(fakeCtx.started[1].startedAt).toBeCloseTo(1.2, 5);
    expect(fakeCtx.started[2].startedAt).toBeCloseTo(1.3, 5);

    // Simulate underrun: playback clock advances past scheduled end (1.4s).
    // Recovery uses a tight cushion (<= 50ms) rather than full initial bufferMs.
    fakeCtx.currentTime = 2.0;
    await svc.process(envelope);
    expect(fakeCtx.started[3].startedAt).toBeCloseTo(2.05, 5);

    // Overrun beyond maxAheadSec (0.5s) drops excess blocks instead of overlapping.
    for (let i = 0; i < 6; i++) {
      await svc.process(envelope);
    }
    const countBeforeOverrun = fakeCtx.started.length;
    await svc.process(envelope);
    expect(fakeCtx.started.length).toBe(countBeforeOverrun);
  });

  it("ignores non-audio JSON responses (e.g. queued MIDI replies) cleanly", async () => {
    const { svc } = createAudioOutput();
    svc.configure({ sampleRate: 44100, channels: 2, stream: true });

    await svc.process({
      meta: { status: 200, contentType: "application/json" },
      body: { queued: 1, pending: 1 },
    });
    expect(fakeCtx.started).toHaveLength(0);
  });
});
