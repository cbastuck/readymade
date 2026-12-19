import { AppInstance, ServiceClass } from "hkp-frontend/src/types";
import ServiceBase from "./ServiceBase";
import { toArrayBuffer } from "./helpers";
import { decodeBuffer } from "./audio/audioHelper";
import {
  convertToFloat32Array,
  isFloatRingBuffer,
} from "hkp-frontend/src/runtime/rest/Data";
import AudioOutputUI from "./AudioOutputUI";

const serviceId = "hookup.to/service/audio-output";
const serviceName = "Audio Output";

type State = {
  fadeInTime: number;
  sampleRate: number;
  channels: number;
  stream: boolean;
  bufferMs: number;
};

function bytesToFloat32Array(bytes: Uint8Array): Float32Array {
  const count = Math.floor(bytes.byteLength / 4);
  if (count <= 0) {
    return new Float32Array(0);
  }
  const byteLength = count * 4;
  if (bytes.byteOffset % 4 === 0) {
    return new Float32Array(bytes.buffer, bytes.byteOffset, count);
  }
  const copy = new Uint8Array(byteLength);
  copy.set(bytes.subarray(0, byteLength));
  return new Float32Array(copy.buffer);
}

/**
 * Extracts raw interleaved float32 PCM samples from a FloatRingBuffer, raw
 * typed array / ArrayBuffer, or an HTTP binary response envelope
 * (`{ meta, binary: Uint8Array }`) such as one returned by `http-client`.
 */
export function extractFloat32Pcm(params: any): Float32Array | null {
  if (!params) {
    return null;
  }
  if (isFloatRingBuffer(params)) {
    return convertToFloat32Array(params.array);
  }
  if (params instanceof Float32Array) {
    return params;
  }
  if (params instanceof Uint8Array) {
    return bytesToFloat32Array(params);
  }
  if (params instanceof ArrayBuffer) {
    return new Float32Array(params, 0, Math.floor(params.byteLength / 4));
  }
  if (typeof params === "object" && params.binary) {
    if (params.binary instanceof Float32Array) {
      return params.binary;
    }
    if (params.binary instanceof Uint8Array) {
      return bytesToFloat32Array(params.binary);
    }
    if (params.binary instanceof ArrayBuffer) {
      return new Float32Array(
        params.binary,
        0,
        Math.floor(params.binary.byteLength / 4),
      );
    }
  }
  return null;
}

export function pcmToAudioBuffer(
  audioCtx: AudioContext,
  floats: Float32Array,
  sampleRate: number,
  channels: number,
): AudioBuffer | null {
  const ch = channels === 2 ? 2 : 1;
  const frames = Math.floor(floats.length / ch);
  if (frames <= 0) {
    return null;
  }
  const buffer = audioCtx.createBuffer(ch, frames, sampleRate);
  if (ch === 1) {
    buffer.getChannelData(0).set(floats.subarray(0, frames));
  } else {
    const left = buffer.getChannelData(0);
    const right = buffer.getChannelData(1);
    for (let i = 0; i < frames; i++) {
      left[i] = floats[i * 2];
      right[i] = floats[i * 2 + 1];
    }
  }
  return buffer;
}

class AudioOutput extends ServiceBase<State> {
  audioCtx: AudioContext;
  analyser: AnalyserNode;
  private nextStartTime = 0;

  constructor(
    app: AppInstance,
    board: string,
    descriptor: ServiceClass,
    id: string,
  ) {
    super(app, board, descriptor, id, {
      fadeInTime: 0,
      sampleRate: 24000,
      channels: 1,
      stream: false,
      bufferMs: 80,
    });

    const AudioContextClass =
      window.AudioContext || (window as any).webkitAudioContext;
    this.audioCtx = new AudioContextClass();
    this.analyser = this.audioCtx.createAnalyser();
    this.analyser.minDecibels = -90;
    this.analyser.maxDecibels = -10;
    this.analyser.smoothingTimeConstant = 0.85;
    this.analyser.connect(this.audioCtx.destination);
  }

  configure(config: any) {
    const { fadeInTime, sampleRate, channels, stream, bufferMs, reset } =
      config;
    if (fadeInTime !== undefined) {
      this.state.fadeInTime = fadeInTime;
      this.app.notify(this, { fadeInTime });
    }
    if (typeof sampleRate === "number" && sampleRate > 0) {
      this.state.sampleRate = sampleRate;
      this.app.notify(this, { sampleRate });
    }
    if (channels === 1 || channels === 2) {
      this.state.channels = channels;
      this.app.notify(this, { channels });
    }
    if (typeof stream === "boolean") {
      this.state.stream = stream;
      if (!stream) {
        this.nextStartTime = 0;
      }
      this.app.notify(this, { stream });
    }
    if (typeof bufferMs === "number" && bufferMs > 0) {
      this.state.bufferMs = bufferMs;
      this.app.notify(this, { bufferMs });
    }
    if (reset === true) {
      this.nextStartTime = 0;
    }

    if (config.command) {
      if (
        config.command.action === "visualize" &&
        config.command.params?.canvas
      ) {
        this.visualize(config.command.params.canvas);
      }
    }
  }

  destroy() {
    this.nextStartTime = 0;
    if (this.audioCtx) {
      this.audioCtx.close();
    }
  }

  // taken from: https://github.com/mdn/voice-change-o-matic
  visualize = (canvas: HTMLCanvasElement) => {
    const WIDTH = canvas.width;
    const HEIGHT = canvas.height;

    this.analyser.fftSize = 256;
    const bufferLengthAlt = this.analyser.frequencyBinCount;
    const dataArrayAlt = new Uint8Array(bufferLengthAlt);
    const canvasCtx = canvas.getContext("2d")!;
    canvasCtx.clearRect(0, 0, WIDTH, HEIGHT);

    const drawAlt = () => {
      this.analyser.getByteFrequencyData(dataArrayAlt);
      canvasCtx.fillStyle = "white";
      canvasCtx.fillRect(0, 0, WIDTH, HEIGHT);

      const barWidth = (WIDTH / bufferLengthAlt) * 2.5;
      let x = 0;
      for (let i = 0; i < bufferLengthAlt; i++) {
        const barHeight = dataArrayAlt[i];
        canvasCtx.fillStyle = `rgb(65, 131, ${barHeight + 150})`;
        canvasCtx.fillRect(x, HEIGHT - barHeight / 2, barWidth, barHeight / 2);
        x += barWidth + 1;
      }
      requestAnimationFrame(drawAlt);
    };

    drawAlt();
  };

  async process(params: any) {
    if (!params) {
      return params;
    }

    if (this.audioCtx.state === "suspended") {
      this.audioCtx.resume().catch(() => {});
    }

    // Streaming overrun: the producer ran ahead of the audio clock. Drop the
    // block before allocating any AudioBuffer / source node for it, instead
    // of snapping backwards over already-scheduled audio.
    if (this.state.stream && this.nextStartTime > 0) {
      const leadSec = Math.max(0.01, this.state.bufferMs / 1000);
      const maxAheadSec = Math.max(0.5, leadSec * 4);
      if (this.nextStartTime - this.audioCtx.currentTime > maxAheadSec) {
        return params;
      }
    }

    let source: AudioBufferSourceNode | undefined;

    if (params instanceof Blob || params instanceof File) {
      const ab = await toArrayBuffer(params);
      if (ab.byteLength > 0) {
        try {
          const buffer = await decodeBuffer(this.audioCtx, ab);
          source = this.audioCtx.createBufferSource();
          source.buffer = buffer;
        } catch (err) {
          console.error(
            "AudioOutput decodeBuffer() failed",
            err,
            ab.byteLength,
          );
        }
      }
    }

    if (
      !source &&
      typeof AudioBuffer !== "undefined" &&
      params instanceof AudioBuffer
    ) {
      source = this.audioCtx.createBufferSource();
      source.buffer = params;
    }

    // Raw float32 PCM samples (FloatRingBuffer, typed array, ArrayBuffer, or
    // HTTP response envelope `{ meta, binary: Uint8Array }`).
    if (!source) {
      const floats = extractFloat32Pcm(params);
      if (floats && floats.length > 0) {
        const buffer = pcmToAudioBuffer(
          this.audioCtx,
          floats,
          this.state.sampleRate,
          this.state.channels,
        );
        if (buffer) {
          source = this.audioCtx.createBufferSource();
          source.buffer = buffer;
        }
      }
    }

    if (source && source.buffer) {
      let startAt: number | undefined;
      if (this.state.stream) {
        const now = this.audioCtx.currentTime;
        const leadSec = Math.max(0.01, this.state.bufferMs / 1000);
        if (this.nextStartTime === 0) {
          this.nextStartTime = now + leadSec;
        } else if (this.nextStartTime < now + 0.005) {
          // Underrun: resume promptly with a tight safety cushion rather than
          // inserting the full initial jitter buffer as silence.
          this.nextStartTime = now + Math.min(leadSec, 0.05);
        }
        startAt = this.nextStartTime;
        this.nextStartTime = startAt + source.buffer.duration;
      }

      const fadeInOut = this.state.fadeInTime / 1000;
      if (this.state.fadeInTime > 0) {
        const duration = source.buffer.duration;
        const t0 = startAt ?? this.audioCtx.currentTime;
        const gainNode = this.audioCtx.createGain();
        source.connect(gainNode);
        gainNode.connect(this.analyser);
        gainNode.gain.setValueAtTime(0, t0);
        gainNode.gain.linearRampToValueAtTime(1, t0 + fadeInOut);
        gainNode.gain.linearRampToValueAtTime(
          1,
          Math.max(t0 + fadeInOut, t0 + duration - fadeInOut),
        );
        gainNode.gain.linearRampToValueAtTime(0, t0 + duration);
      } else {
        source.connect(this.analyser);
      }

      source.onended = () => source!.disconnect();
      if (startAt !== undefined) {
        source.start(startAt);
      } else {
        source.start();
      }
    }

    return params;
  }
}

const descriptor = {
  serviceName,
  serviceId,
  create: (
    app: AppInstance,
    board: string,
    descriptor: ServiceClass,
    id: string,
  ) => new AudioOutput(app, board, descriptor, id),
  createUI: AudioOutputUI,
};

export default descriptor;
