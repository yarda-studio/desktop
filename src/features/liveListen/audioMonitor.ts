/**
 * Low-latency jitter-buffered Web Audio monitor for playing received OMT LAN
 * audio (or any incoming PCM stream) locally to speakers/headphones.
 */

export function resampleFloatPcm(
  samples: Float32Array,
  inputSampleRate: number,
  outputSampleRate: number,
): Float32Array {
  if (
    samples.length === 0 ||
    inputSampleRate <= 0 ||
    outputSampleRate <= 0 ||
    inputSampleRate === outputSampleRate
  ) {
    return samples;
  }
  const ratio = inputSampleRate / outputSampleRate;
  const outLength = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const pos = i * ratio;
    const idx = Math.min(samples.length - 1, Math.floor(pos));
    const frac = pos - idx;
    const a = samples[idx] ?? 0;
    const b = samples[Math.min(samples.length - 1, idx + 1)] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

export interface AudioMonitorBufferOptions {
  prebufferMs?: number;
  maxBufferMs?: number;
  targetBufferMs?: number;
}

export interface AudioMonitorBuffer {
  push(samples: Float32Array, inputSampleRate?: number): void;
  read(output: Float32Array): number;
  clear(): void;
  bufferedSamples(): number;
}

/**
 * Bounded float32 ring buffer with jitter pre-buffering and overflow trimming so
 * LAN jitter neither clicks on slight gaps nor builds multi-second latency.
 */
export function createAudioMonitorBuffer(
  outputSampleRate: number,
  options: AudioMonitorBufferOptions = {},
): AudioMonitorBuffer {
  const prebufferSamples = Math.max(
    1,
    Math.round(((options.prebufferMs ?? 100) / 1000) * outputSampleRate),
  );
  const maxSamples = Math.max(
    prebufferSamples * 2,
    Math.round(((options.maxBufferMs ?? 360) / 1000) * outputSampleRate),
  );
  const targetSamples = Math.min(
    maxSamples,
    Math.max(
      prebufferSamples,
      Math.round(((options.targetBufferMs ?? 140) / 1000) * outputSampleRate),
    ),
  );

  const ring = new Float32Array(maxSamples);
  let readIdx = 0;
  let writeIdx = 0;
  let count = 0;
  let primed = false;

  // Continuous linear-resampler state so chunk boundaries never click when
  // input sample rate differs from AudioContext.sampleRate (e.g. 48 kHz -> 44.1 kHz).
  let lastInputRate = 0;
  let resamplePos = 0;
  let prevSample = 0;
  let hasPrevSample = false;

  const dropOldest = (dropCount: number) => {
    const n = Math.min(dropCount, count);
    readIdx = (readIdx + n) % maxSamples;
    count -= n;
  };

  const pushOne = (sample: number) => {
    if (count === maxSamples) {
      readIdx = (readIdx + 1) % maxSamples;
      count -= 1;
    }
    ring[writeIdx] = sample;
    writeIdx = (writeIdx + 1) % maxSamples;
    count += 1;
  };

  const pushContinuousResampled = (rawSamples: Float32Array, inputSampleRate: number) => {
    if (inputSampleRate <= 0 || outputSampleRate <= 0 || inputSampleRate === outputSampleRate) {
      lastInputRate = inputSampleRate;
      resamplePos = 0;
      prevSample = rawSamples[rawSamples.length - 1] ?? 0;
      hasPrevSample = rawSamples.length > 0;

      if (rawSamples.length >= maxSamples) {
        const tail = rawSamples.subarray(rawSamples.length - targetSamples);
        readIdx = 0;
        writeIdx = tail.length % maxSamples;
        count = tail.length;
        ring.set(tail, 0);
        primed = count >= prebufferSamples;
        return;
      }
      if (count + rawSamples.length > maxSamples) {
        const trimTo = Math.max(0, targetSamples - rawSamples.length);
        dropOldest(count - trimTo);
      }
      for (let i = 0; i < rawSamples.length; i += 1) {
        ring[writeIdx] = rawSamples[i];
        writeIdx = (writeIdx + 1) % maxSamples;
      }
      count += rawSamples.length;
      if (!primed && count >= prebufferSamples) {
        primed = true;
      }
      return;
    }

    if (lastInputRate !== inputSampleRate) {
      lastInputRate = inputSampleRate;
      resamplePos = 0;
      hasPrevSample = false;
    }

    const step = inputSampleRate / outputSampleRate;
    const n = rawSamples.length;
    const approxOut = Math.ceil((n + 1) / step);
    if (count + approxOut > maxSamples) {
      const trimTo = Math.max(0, targetSamples - approxOut);
      dropOldest(count - trimTo);
    }

    while (resamplePos <= n - 1) {
      let val: number;
      if (resamplePos < 0) {
        const a = hasPrevSample ? prevSample : rawSamples[0];
        const frac = resamplePos + 1;
        val = a + (rawSamples[0] - a) * frac;
      } else {
        const idx = Math.floor(resamplePos);
        const frac = resamplePos - idx;
        const a = rawSamples[idx];
        const b = idx + 1 < n ? rawSamples[idx + 1] : a;
        val = a + (b - a) * frac;
      }
      pushOne(val);
      resamplePos += step;
    }

    prevSample = rawSamples[n - 1];
    hasPrevSample = true;
    resamplePos -= n;

    if (!primed && count >= prebufferSamples) {
      primed = true;
    }
  };

  return {
    push(rawSamples, inputSampleRate = outputSampleRate) {
      if (rawSamples.length === 0) return;
      pushContinuousResampled(rawSamples, inputSampleRate);
    },

    read(output) {
      output.fill(0);
      if (!primed || count === 0) {
        return 0;
      }
      const take = Math.min(output.length, count);
      for (let i = 0; i < take; i += 1) {
        output[i] = ring[readIdx];
        readIdx = (readIdx + 1) % maxSamples;
      }
      count -= take;

      // Apply short fade-out on underrun to avoid hard discontinuity clicks.
      if (take < output.length) {
        const fadeLen = Math.min(32, take);
        for (let i = 0; i < fadeLen; i += 1) {
          const idx = take - fadeLen + i;
          output[idx] *= (fadeLen - 1 - i) / Math.max(1, fadeLen);
        }
        primed = false;
      }
      return take;
    },

    clear() {
      readIdx = 0;
      writeIdx = 0;
      count = 0;
      primed = false;
      lastInputRate = 0;
      resamplePos = 0;
      prevSample = 0;
      hasPrevSample = false;
    },

    bufferedSamples() {
      return count;
    },
  };
}

export interface AudioMonitorSession {
  pushSamples(samples: Float32Array, sampleRate: number): void;
  setEnabled(enabled: boolean): Promise<void>;
  setVolume(volume: number): void;
  clear(): void;
  stop(): Promise<void>;
}

export function createWebAudioMonitor(
  initialEnabled = false,
  initialVolume = 0.8,
): AudioMonitorSession {
  let enabled = initialEnabled;
  let volume = Math.max(0, Math.min(1, initialVolume));
  let ctx: AudioContext | null = null;
  let processor: ScriptProcessorNode | null = null;
  let gainNode: GainNode | null = null;
  let buffer: AudioMonitorBuffer | null = null;
  let stopped = false;

  const ensureGraph = async () => {
    if (stopped || typeof window === "undefined") return;
    if (!ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      ctx = new AudioCtx();
      buffer = createAudioMonitorBuffer(ctx.sampleRate);
      processor = ctx.createScriptProcessor(2048, 0, 2);
      gainNode = ctx.createGain();
      gainNode.gain.value = enabled ? volume : 0;

      const monoScratch = new Float32Array(2048);
      processor.onaudioprocess = (event) => {
        const outL = event.outputBuffer.getChannelData(0);
        const outR = event.outputBuffer.numberOfChannels > 1 ? event.outputBuffer.getChannelData(1) : null;
        if (!enabled || !buffer) {
          outL.fill(0);
          outR?.fill(0);
          return;
        }
        buffer.read(monoScratch);
        outL.set(monoScratch);
        if (outR) {
          outR.set(monoScratch);
        }
      };

      processor.connect(gainNode);
      gainNode.connect(ctx.destination);
    }

    if (ctx.state === "suspended" && enabled) {
      await ctx.resume().catch(() => {});
    }
  };

  if (enabled) {
    void ensureGraph();
  }

  return {
    pushSamples(samples, sampleRate) {
      if (stopped || !enabled || samples.length === 0) return;
      if (!ctx) {
        void ensureGraph();
        return;
      }
      if (ctx.state === "suspended") {
        void ctx.resume().catch(() => {});
      }
      buffer?.push(samples, sampleRate);
    },

    async setEnabled(nextEnabled) {
      enabled = nextEnabled;
      if (gainNode && ctx) {
        gainNode.gain.setTargetAtTime(enabled ? volume : 0, ctx.currentTime, 0.015);
      }
      if (!enabled) {
        buffer?.clear();
      } else {
        await ensureGraph();
      }
    },

    setVolume(nextVolume) {
      volume = Math.max(0, Math.min(1, nextVolume));
      if (gainNode && ctx && enabled) {
        gainNode.gain.setTargetAtTime(volume, ctx.currentTime, 0.015);
      }
    },

    clear() {
      buffer?.clear();
    },

    async stop() {
      if (stopped) return;
      stopped = true;
      buffer?.clear();
      if (processor) {
        processor.onaudioprocess = null;
        try {
          processor.disconnect();
        } catch {
          // Ignore disconnect errors during teardown.
        }
        processor = null;
      }
      if (gainNode) {
        try {
          gainNode.disconnect();
        } catch {
          // Ignore disconnect errors during teardown.
        }
        gainNode = null;
      }
      if (ctx) {
        await ctx.close().catch(() => {});
        ctx = null;
      }
      buffer = null;
    },
  };
}
