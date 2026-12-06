/**
 * Microphone & soundboard audio capture for Live Listen.
 *
 * Captures raw mono/stereo PCM without browser voice-processing filters
 * (echo cancellation / AGC / noise suppression distort sanctuary PA feeds),
 * selects Mix / Left / Right channels, downsamples to 16 kHz Int16 mono,
 * computes RMS meter levels, and segments speech bursts for offline Whisper.
 */

export type ChannelMode = "mix" | "left" | "right";

export interface AudioInputDevice {
  deviceId: string;
  label: string;
}

export const TARGET_SAMPLE_RATE = 16_000;

export function extractChannel(
  left: Float32Array,
  right: Float32Array | null,
  mode: ChannelMode,
): Float32Array {
  if (!right || mode === "left") return left;
  if (mode === "right") return right;
  const out = new Float32Array(left.length);
  for (let i = 0; i < left.length; i += 1) {
    out[i] = 0.5 * (left[i] + right[i]);
  }
  return out;
}

export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / samples.length);
}

/**
 * Downsamples float [-1, 1] mono audio to 16 kHz signed 16-bit PCM using
 * box-averaged decimation / linear interpolation.
 */
export function downsampleTo16kPcm(samples: Float32Array, inputSampleRate: number): Int16Array {
  if (samples.length === 0) return new Int16Array(0);
  if (inputSampleRate === TARGET_SAMPLE_RATE) {
    const out = new Int16Array(samples.length);
    for (let i = 0; i < samples.length; i += 1) {
      const clamped = Math.max(-1, Math.min(1, samples[i]));
      out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    }
    return out;
  }

  const ratio = inputSampleRate / TARGET_SAMPLE_RATE;
  const outLength = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Int16Array(outLength);

  if (ratio > 1) {
    // Average across each source bin to prevent aliasing on downsampling.
    for (let i = 0; i < outLength; i += 1) {
      const start = Math.floor(i * ratio);
      const end = Math.min(samples.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
      let acc = 0;
      for (let j = start; j < end; j += 1) {
        acc += samples[j];
      }
      const avg = Math.max(-1, Math.min(1, acc / (end - start)));
      out[i] = avg < 0 ? Math.round(avg * 32768) : Math.round(avg * 32767);
    }
  } else {
    for (let i = 0; i < outLength; i += 1) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = samples[idx] ?? 0;
      const b = samples[Math.min(samples.length - 1, idx + 1)] ?? a;
      const interp = Math.max(-1, Math.min(1, a + (b - a) * frac));
      out[i] = interp < 0 ? Math.round(interp * 32768) : Math.round(interp * 32767);
    }
  }
  return out;
}

export const DEFAULT_MAX_RECORDING_MS = 10_000;

export function computePcm16Rms(pcm: Int16Array): number {
  if (pcm.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    const norm = pcm[i] / 32768;
    sumSq += norm * norm;
  }
  return Math.sqrt(sumSq / pcm.length);
}

/** Splits a 10s backlog PCM buffer into paced slices for smooth WebSocket replay. */
export function splitPcmFrames(pcm: Int16Array, chunkSamples = 4096): Int16Array[] {
  if (pcm.length === 0 || chunkSamples <= 0) return [];
  const slices: Int16Array[] = [];
  for (let i = 0; i < pcm.length; i += chunkSamples) {
    slices.push(pcm.subarray(i, Math.min(pcm.length, i + chunkSamples)));
  }
  return slices;
}

export interface RollingAudioBuffer {
  push(pcm: Int16Array): void;
  snapshot(maxMs?: number): Int16Array;
  clear(): void;
}

/**
 * Retains up to `maxDurationMs` (default 10 s) of recent 16 kHz mono PCM so an
 * operator can analyze a full 10-second spoken context clip on demand.
 */
export function createRollingAudioBuffer(
  maxDurationMs = DEFAULT_MAX_RECORDING_MS,
  sampleRate = TARGET_SAMPLE_RATE,
): RollingAudioBuffer {
  const maxSamples = Math.max(1, Math.round((maxDurationMs / 1000) * sampleRate));
  let chunks: Int16Array[] = [];
  let total = 0;

  return {
    push(pcm) {
      if (pcm.length === 0) return;
      chunks.push(pcm);
      total += pcm.length;
      while (total > maxSamples && chunks.length > 0) {
        const excess = total - maxSamples;
        const head = chunks[0];
        if (head.length <= excess) {
          chunks.shift();
          total -= head.length;
        } else {
          chunks[0] = head.slice(excess);
          total -= excess;
        }
      }
    },
    snapshot(maxMs = maxDurationMs) {
      const targetSamples = Math.max(1, Math.round((maxMs / 1000) * sampleRate));
      const len = Math.min(total, targetSamples);
      if (len === 0) return new Int16Array(0);
      const out = new Int16Array(len);
      let remaining = len;
      for (let i = chunks.length - 1; i >= 0 && remaining > 0; i -= 1) {
        const chunk = chunks[i];
        const take = Math.min(remaining, chunk.length);
        const startOffset = chunk.length - take;
        out.set(chunk.subarray(startOffset), remaining - take);
        remaining -= take;
      }
      return out;
    },
    clear() {
      chunks = [];
      total = 0;
    },
  };
}

export interface VadAccumulatorOptions {
  sampleRate?: number;
  speechThreshold?: number;
  preRollMs?: number;
  minSegmentMs?: number;
  maxSegmentMs?: number;
  silenceMs?: number;
  onSegment: (samples: Int16Array) => void;
}

export interface VadAccumulator {
  push(pcm: Int16Array, rms: number): void;
  flush(force?: boolean): void;
  reset(): void;
}

/**
 * Buffers 16 kHz PCM into voiced speech bursts (up to 10s context, with pre-roll
 * and silence hang-time) so offline Whisper transcribes complete thoughts cleanly.
 */
export function createVadAccumulator(opts: VadAccumulatorOptions): VadAccumulator {
  const sampleRate = opts.sampleRate ?? TARGET_SAMPLE_RATE;
  const speechThreshold = opts.speechThreshold ?? 0.015;
  const preRollSamples = Math.round(((opts.preRollMs ?? 300) / 1000) * sampleRate);
  const minSegmentSamples = Math.round(((opts.minSegmentMs ?? 1200) / 1000) * sampleRate);
  const maxSegmentSamples = Math.round(((opts.maxSegmentMs ?? DEFAULT_MAX_RECORDING_MS) / 1000) * sampleRate);
  const silenceSamplesLimit = Math.round(((opts.silenceMs ?? 700) / 1000) * sampleRate);

  let preRoll: number[] = [];
  let activeBuffer: number[] = [];
  let speaking = false;
  let silenceSamples = 0;

  const emitActive = (force: boolean) => {
    if (activeBuffer.length === 0) return;
    if (force || activeBuffer.length >= minSegmentSamples) {
      opts.onSegment(Int16Array.from(activeBuffer));
    }
    activeBuffer = [];
    speaking = false;
    silenceSamples = 0;
  };

  return {
    push(pcm, rms) {
      if (pcm.length === 0) return;
      const isSpeech = rms >= speechThreshold;

      if (!speaking) {
        if (isSpeech) {
          speaking = true;
          silenceSamples = 0;
          activeBuffer = preRoll.slice();
          for (let i = 0; i < pcm.length; i += 1) activeBuffer.push(pcm[i]);
          preRoll = [];
        } else {
          for (let i = 0; i < pcm.length; i += 1) preRoll.push(pcm[i]);
          if (preRoll.length > preRollSamples) {
            preRoll = preRoll.slice(preRoll.length - preRollSamples);
          }
          return;
        }
      } else {
        for (let i = 0; i < pcm.length; i += 1) activeBuffer.push(pcm[i]);
        if (isSpeech) {
          silenceSamples = 0;
        } else {
          silenceSamples += pcm.length;
        }
      }

      if (activeBuffer.length >= maxSegmentSamples) {
        emitActive(true);
      } else if (speaking && silenceSamples >= silenceSamplesLimit && activeBuffer.length >= minSegmentSamples) {
        emitActive(false);
      }
    },
    flush(force = false) {
      emitActive(force);
      preRoll = [];
    },
    reset() {
      preRoll = [];
      activeBuffer = [];
      speaking = false;
      silenceSamples = 0;
    },
  };
}

export async function listAudioInputs(): Promise<AudioInputDevice[]> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) {
    return [];
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === "audioinput")
    .map((d, index) => ({
      deviceId: d.deviceId,
      label: d.label.trim() || `Microphone ${index + 1}`,
    }));
}

export interface AudioCaptureCallbacks {
  onPcmFrame: (pcm: Int16Array, rms: number) => void;
  onSpeechSegment?: (samples: Int16Array) => void;
  onLevel?: (rms: number) => void;
  onError?: (message: string) => void;
}

export interface StartAudioCaptureOptions extends AudioCaptureCallbacks {
  deviceId?: string;
  channelMode?: ChannelMode;
  paused?: boolean;
  /** When true, records strictly into the 10s RAM ring buffer ("sleep" standby) without forwarding frames. */
  standby?: boolean;
}

export interface AudioCaptureSession {
  setChannelMode(mode: ChannelMode): void;
  setPaused(paused: boolean): void;
  setStandby(standby: boolean): void;
  clearRollingBuffer(): void;
  getRecentAudio(maxMs?: number): Int16Array;
  flushVad(force?: boolean): void;
  stop(): Promise<void>;
}

export async function startAudioCapture(
  opts: StartAudioCaptureOptions,
): Promise<AudioCaptureSession> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("Audio capture isn't supported in this window.");
  }

  let channelMode: ChannelMode = opts.channelMode ?? "mix";
  let paused = Boolean(opts.paused);
  let standby = Boolean(opts.standby);

  const audioConstraints: MediaTrackConstraints = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: { ideal: 2 },
    ...(opts.deviceId ? { deviceId: { exact: opts.deviceId } } : {}),
  };

  const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    stream.getTracks().forEach((t) => t.stop());
    throw new Error("Web Audio API isn't available.");
  }

  const ctx = new AudioCtx();
  if (ctx.state === "suspended") {
    await ctx.resume();
  }

  const source = ctx.createMediaStreamSource(stream);
  // ScriptProcessor works synchronously without external AudioWorklet module URL issues
  // across Vite and Tauri production bundles.
  const processor = ctx.createScriptProcessor(2048, 2, 1);
  const silentGain = ctx.createGain();
  silentGain.gain.value = 0;

  const vad = opts.onSpeechSegment
    ? createVadAccumulator({ onSegment: opts.onSpeechSegment })
    : null;
  const rolling = createRollingAudioBuffer(DEFAULT_MAX_RECORDING_MS);

  processor.onaudioprocess = (event) => {
    if (paused) {
      opts.onLevel?.(0);
      return;
    }
    const left = event.inputBuffer.getChannelData(0);
    const right = event.inputBuffer.numberOfChannels > 1 ? event.inputBuffer.getChannelData(1) : null;
    const mono = extractChannel(left, right, channelMode);
    const rms = computeRms(mono);
    opts.onLevel?.(rms);
    const pcm = downsampleTo16kPcm(mono, ctx.sampleRate);
    rolling.push(pcm);
    if (!standby) {
      opts.onPcmFrame(pcm, rms);
      vad?.push(pcm, rms);
    }
  };

  source.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(ctx.destination);

  let stopped = false;
  return {
    setChannelMode(mode) {
      channelMode = mode;
    },
    setPaused(nextPaused) {
      if (nextPaused && !paused) {
        vad?.flush();
        rolling.clear();
        opts.onLevel?.(0);
      }
      paused = nextPaused;
    },
    setStandby(nextStandby) {
      if (nextStandby && !standby) {
        vad?.reset();
      }
      standby = nextStandby;
    },
    clearRollingBuffer() {
      rolling.clear();
    },
    getRecentAudio(maxMs = DEFAULT_MAX_RECORDING_MS) {
      return rolling.snapshot(maxMs);
    },
    flushVad(force = true) {
      vad?.flush(force);
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      if (!standby) {
        vad?.flush();
      }
      processor.onaudioprocess = null;
      try {
        processor.disconnect();
        source.disconnect();
        silentGain.disconnect();
      } catch {
        // Ignore already-disconnected nodes on teardown.
      }
      stream.getTracks().forEach((track) => track.stop());
      if (ctx.state !== "closed") {
        await ctx.close().catch(() => {});
      }
    },
  };
}
