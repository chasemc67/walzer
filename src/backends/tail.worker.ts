// Renders what still rings at a jump target. The player's engine picks up the notes held
// there but starts with empty echo and reverb buffers; this second engine plays the seconds
// before the target, then keeps only what rings on, and the worklet mixes that in.
import type { SampleData } from "./assets.ts";
import { loadWasmScore, type EngineExports } from "./wasm-runtime.ts";

export interface TailRequest {
  id: number;
  module: WebAssembly.Module;
  /** The score as JSON bytes, and the recordings this worker has not been sent yet. */
  program: ArrayBuffer;
  samples: Record<string, SampleData>;
  sampleRate: number;
  intensity: number;
  /** Jump target and how long before it to start playing, in seconds. */
  position: number;
  lookback: number;
  /** Seconds of tail to render. */
  length: number;
  /** Indices of tracks silenced by mute/solo. */
  muted?: number[];
}
export type TailReply =
  | { type: "tail"; id: number; offset: number; data: Float32Array }
  | { type: "error"; id: number; message: string };

const BLOCK = 4096,
  CHUNK = 2 * BLOCK,
  FADE = 0.5;
let engine: Promise<EngineExports> | undefined,
  // The last engine loaded keeps every recording received so far for the next one.
  base = 0,
  latest = 0;

// Let a newer request in between chunks; timers would be clamped to 4 ms each.
const channel = new MessageChannel(),
  waiting: (() => void)[] = [];
channel.port1.onmessage = () => waiting.shift()?.();
const breathe = () =>
  new Promise<void>((resolve) => {
    waiting.push(resolve);
    channel.port2.postMessage(0);
  });

self.onmessage = async ({ data }: MessageEvent<TailRequest>) => {
  const id = (latest = data.id);
  try {
    engine ??= WebAssembly.instantiate(data.module, {}).then(
      (instance) => instance.exports as EngineExports,
    );
    const e = await engine;
    // Always load, even when superseded: the recordings sent along are not sent again.
    const handle = loadWasmScore(
      e,
      new Uint8Array(data.program),
      data.samples,
      data.sampleRate,
      base,
    );
    if (base) e.music_destroy(base);
    base = handle;
    if (id !== latest) return;
    const rate = data.sampleRate,
      target = Math.round(data.position * rate),
      start = Math.max(0, target - Math.round(data.lookback * rate));
    e.music_intensity(handle, data.intensity);
    if (data.muted && e.music_track_trim) {
      for (const index of data.muted) e.music_track_trim(handle, index, 0);
    }
    e.music_jump(handle, start);
    for (let at = start, blocks = 0; at < target; blocks++) {
      const frames = Math.min(BLOCK, target - at);
      e.music_render(handle, frames);
      at += frames;
      if (blocks % 8 === 7) {
        await breathe();
        if (id !== latest) return;
      }
    }
    // From here on: no new notes, and the held ones belong to the player's engine.
    e.music_cut(handle, target);
    e.music_fade_voices(handle);
    const total = Math.round(data.length * rate),
      fade = Math.round(FADE * rate);
    for (let offset = 0; offset < total;) {
      const frames = Math.min(CHUNK, total - offset),
        chunk = new Float32Array(frames * 2);
      for (let done = 0; done < frames;) {
        const count = Math.min(BLOCK, frames - done),
          ptr = e.music_render(handle, count);
        chunk.set(new Float32Array(e.memory.buffer, ptr, count * 2), done * 2);
        done += count;
      }
      for (let i = Math.max(0, total - fade - offset); i < frames; i++) {
        const gain = (total - offset - i) / fade;
        chunk[i * 2] *= gain;
        chunk[i * 2 + 1] *= gain;
      }
      const reply: TailReply = { type: "tail", id, offset, data: chunk };
      self.postMessage(reply, { transfer: [chunk.buffer] });
      offset += frames;
      await breathe();
      if (id !== latest) return;
    }
  } catch (error) {
    const reply: TailReply = { type: "error", id, message: String(error) };
    self.postMessage(reply);
  }
};
