// Plays a Score v2 through the Rust engine in an AudioWorklet (public/engine/worklet.js).
// The score loops in the engine; this player reports the position within the loop and the
// number of the pass, hands live edits over at the next bar line, and completes jumps
// with the echoes and reverb that ring at the target (tail.worker.ts).

import { barSeconds, type ScoreV2 } from "../score/types.ts";
import type { SampleData } from "./assets.ts";
import type { TailReply, TailRequest } from "./tail.worker.ts";
import { ringTime } from "./timing.ts";
import { laneLevels } from "../score/lanes.ts";

export { exportTail, ringTime } from "./timing.ts";

/** A score ready to play: its asset table filled in and the PCM of every asset. */
export interface Playable {
  score: ScoreV2;
  samples: Record<string, SampleData>;
}

export interface LiveUpdate {
  /** Increases with every accepted replacement; compare with WasmPlayer.version(). */
  version: number;
  /** Bar (from zero, within the playing loop) at which the replacement takes over. */
  bar: number;
  /** Hand-over time within the playing loop, in seconds. */
  at: number;
  /** The same instant within the replacement's loop. */
  position: number;
}

// A jump is completed with what still rings there: the engine plays this long before the
// target, off the audio thread, and the echoes and reverb it leaves are mixed in.
const TAIL_SECONDS = 4;

/**
 * Where the engine's files (`engine/worklet.js`, `engine/music-engine.wasm`) are served:
 * the app's base URL in the editor (Vite), the site root elsewhere.
 */
export const DEFAULT_BASE: string =
  (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/";

const compiled = new Map<string, Promise<WebAssembly.Module>>();
/** The compiled engine, fetched once per base URL. */
export function wasmModule(base = DEFAULT_BASE) {
  let module = compiled.get(base);
  if (!module) {
    module = fetch(`${base}engine/music-engine.wasm`)
      .then(async (response) => {
        if (!response.ok)
          throw new Error(
            `The Rust engine is missing at ${base}engine/music-engine.wasm.`,
          );
        return WebAssembly.compile(await response.arrayBuffer());
      })
      .catch((error) => {
        compiled.delete(base);
        throw error;
      });
    compiled.set(base, module);
  }
  return module;
}
const canceled = () => new DOMException("Live update canceled.", "AbortError");

export class WasmPlayer {
  readonly backend = "Rust / WASM";
  private context: AudioContext | undefined;
  private node: AudioWorkletNode | undefined;
  private analyser: AnalyserNode | undefined;
  private current = 0;
  private pass = 0;
  private finished = false;
  private intensity = 0.7;
  private muted = new Set<string>();
  private cancelLoad: (() => void) | undefined;
  private active = 0;
  private versions = 0;
  private start = 0;
  private held = false;
  /** Seeks sent to the worklet; positions it reported before the latest one are stale. */
  private epoch = 0;
  private seeks = new Map<number, () => void>();
  /** Scores by version, for the tail worker. */
  private scores = new Map<number, Playable>();
  private tails: Worker | undefined;
  /** Samples the tail worker holds. */
  private tailSent = new Map<string, SampleData>();
  /** Settled once the tail of the latest jump has started to arrive, or there is none. */
  private tailArrived: (() => void) | undefined;
  /** Samples held by the worklet's engines; live reloads omit them. */
  private sent = new Map<string, SampleData>();
  private updates = new Map<
    number,
    { resolve(update: LiveUpdate): void; reject(error: unknown): void }
  >();
  private readonly base: string;
  private readonly output: AudioNode | undefined;
  /**
   * `base` is where `engine/` is served (default: the app's base URL); `output` is the node
   * the music plays into (default: the context's speakers).
   */
  constructor(
    context?: AudioContext,
    options: { base?: string; output?: AudioNode } = {},
  ) {
    this.context = context;
    this.base = options.base ?? DEFAULT_BASE;
    this.output = options.output;
  }
  async load(playable: Playable) {
    this.releaseNode();
    const context =
      this.context ?? new AudioContext({ latencyHint: "interactive" });
    this.context = context;
    await context.audioWorklet.addModule(`${this.base}engine/worklet.js`);
    const module = await wasmModule(this.base);
    if (this.context !== context) return;
    const node = new AudioWorkletNode(context, "music-engine", {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    this.node = node;
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.75;
    node.connect(this.analyser);
    this.analyser.connect(this.output ?? context.destination);
    this.current = 0;
    this.pass = 0;
    this.finished = false;
    const ready = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Audio engine initialization timed out.")),
        20000,
      );
      this.cancelLoad = () => {
        clearTimeout(timeout);
        reject(new DOMException("Playback canceled.", "AbortError"));
      };
      node.port.onmessage = ({ data }) => {
        if (data.type === "ready") {
          clearTimeout(timeout);
          resolve();
        }
        if (data.type === "error") {
          clearTimeout(timeout);
          reject(new Error(data.message));
        }
        if (
          (data.type === "position" || data.type === "paused") &&
          data.epoch === this.epoch
        ) {
          this.current = data.position;
          this.pass = data.loop ?? 0;
        }
        if (data.type === "ended") this.finished = true;
        if (data.type === "sought") {
          if (data.epoch === this.epoch) {
            this.active = Math.max(this.active, data.version);
            this.current = this.start = data.position;
            this.pass = data.loop ?? 0;
            void this.requestTail(data.epoch, data.version, data.timeline);
          }
          for (const [epoch, done] of this.seeks)
            if (epoch <= data.epoch) {
              this.seeks.delete(epoch);
              done();
            }
        }
        if (data.type === "scheduled") {
          this.updates.get(data.version)?.resolve(data);
          this.updates.delete(data.version);
        }
        if (data.type === "live-error") {
          this.updates.get(data.version)?.reject(new Error(data.message));
          this.updates.delete(data.version);
        }
        if (data.type === "swapped" && data.version > this.active) {
          this.active = data.version;
          this.current = this.start = data.position;
          this.pass = data.loop ?? this.pass;
          this.held = false;
        }
      };
    });
    // The JSON carries the score only; recordings travel as raw floats.
    const bytes = new TextEncoder().encode(JSON.stringify(playable.score));
    node.port.postMessage(
      {
        type: "load",
        module,
        program: bytes.buffer,
        samples: playable.samples,
        ...this.timing(playable.score),
      },
      [bytes.buffer],
    );
    await ready;
    this.scores.set(0, playable);
    for (const [id, pcm] of Object.entries(playable.samples))
      this.sent.set(id, pcm);
    this.cancelLoad = undefined;
    this.setControl("intensity", this.intensity);
    if (this.muted.size) this.setMutedTracks(this.muted);
  }
  /** Start the loaded score at `from` seconds within its loop. */
  async play(from = 0) {
    if (!this.context || !this.node)
      throw new Error("Load a composition first.");
    await this.context.resume();
    if (from > 0) {
      // Start with the echoes of what came before, unless they take too long to render.
      const sought = this.seek(from);
      const tail = new Promise<void>((resolve) => (this.tailArrived = resolve));
      await sought;
      await Promise.race([
        tail,
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]);
    }
    this.node?.port.postMessage({ type: "play" });
  }
  /** Ask the tail worker for what rings at `timeline` seconds of the given version. */
  private async requestTail(epoch: number, version: number, timeline: number) {
    const playable = this.scores.get(version),
      context = this.context;
    for (const key of this.scores.keys())
      if (key < this.active) this.scores.delete(key);
    // Without a request nothing will arrive: say so, or a start would wait for it.
    let requested = false;
    try {
      const lookback = playable ? ringTime(playable.score) : 0;
      if (!playable || !context || timeline < 0.02 || !lookback)
        throw new Error("No tail");
      const module = await wasmModule(this.base);
      const node = this.node;
      if (epoch !== this.epoch || !node || context !== this.context)
        throw new Error("Superseded");
      if (!this.tails) {
        this.tails = new Worker(new URL("./tail.worker.js", import.meta.url), {
          type: "module",
        });
        this.tails.onmessage = ({ data }: MessageEvent<TailReply>) => {
          if (data.type === "error") this.tailSent.clear();
          else if (data.id === this.epoch)
            this.node?.port.postMessage(
              {
                type: "tail",
                epoch: data.id,
                offset: data.offset,
                data: data.data,
              },
              [data.data.buffer],
            );
          if (data.id === this.epoch) this.tailArrived?.();
        };
      }
      const samples: Record<string, SampleData> = {};
      for (const [id, pcm] of Object.entries(playable.samples))
        if (this.tailSent.get(id) !== pcm) samples[id] = pcm;
      const bytes = new TextEncoder().encode(JSON.stringify(playable.score));
      const muted = playable.score.tracks.flatMap((t, i) =>
        this.muted.has(t.name) ? [i] : [],
      );
      const request: TailRequest = {
        id: epoch,
        module,
        program: bytes.buffer,
        samples,
        sampleRate: context.sampleRate,
        intensity: this.intensity,
        position: timeline,
        lookback,
        length: Math.min(TAIL_SECONDS, lookback + 1),
        ...(muted.length ? { muted } : {}),
      };
      this.tails.postMessage(request, [bytes.buffer]);
      for (const [id, pcm] of Object.entries(samples))
        this.tailSent.set(id, pcm);
      requested = true;
    } catch {
      // The jump itself has happened; it only goes without its tail.
    }
    if (!requested && epoch === this.epoch) this.tailArrived?.();
  }
  async pause() {
    this.node?.port.postMessage({ type: "pause" });
  }
  async resume() {
    if (!this.context || !this.node)
      throw new Error("Load a composition first.");
    await this.context.resume();
    this.node?.port.postMessage({ type: "play" });
  }
  /**
   * Jump to `position` seconds within the loop while playing or paused. What sounded before
   * fades out, and notes already held there (also those ringing across the wrap) are picked
   * up partway through. A queued replacement takes over at once.
   */
  seek(position: number) {
    const node = this.node;
    if (!node) return Promise.reject(new Error("Load a composition first."));
    const epoch = ++this.epoch;
    this.current = this.start = Math.max(0, position);
    this.held = true;
    const done = new Promise<void>((resolve) => this.seeks.set(epoch, resolve));
    node.port.postMessage({ type: "seek", epoch, position: this.current });
    return done;
  }
  /**
   * Replace the playing score at the next bar line without restarting: notes already
   * sounding and effect tails finish on the old score, events from the boundary on come from
   * the new one. A newer call supersedes a replacement that has not taken over yet.
   */
  async update(playable: Playable): Promise<LiveUpdate> {
    const node = this.node;
    if (!node) throw new Error("Load a composition first.");
    const version = ++this.versions;
    const samples: Record<string, SampleData> = {};
    for (const [id, pcm] of Object.entries(playable.samples))
      if (this.sent.get(id) !== pcm) samples[id] = pcm;
    // A newer update supersedes this one before it reaches the worklet. Once posted, the
    // worklet itself replaces a queued update that has not taken over yet.
    if (node !== this.node || version !== this.versions) throw canceled();
    const bytes = new TextEncoder().encode(JSON.stringify(playable.score));
    const reply = new Promise<LiveUpdate>((resolve, reject) =>
      this.updates.set(version, { resolve, reject }),
    );
    node.port.postMessage(
      {
        type: "live",
        version,
        program: bytes.buffer,
        samples,
        ...this.timing(playable.score),
      },
      [bytes.buffer],
    );
    const update = await reply;
    this.scores.set(version, playable);
    for (const [id, pcm] of Object.entries(samples)) this.sent.set(id, pcm);
    return update;
  }
  stop() {
    this.dispose();
  }
  /**
   * Play track `name` at `level` (the lane level of laneLevels) right away, in every score
   * loaded so far, as a fader would; undefined plays it as written again. Scores loaded later
   * play as written: a fader move written into the code arrives with its new level.
   */
  setTrackLevel(name: string, level: number | undefined) {
    this.node?.port.postMessage({ type: "level", track: name, level });
  }
  /**
   * Silence every track in `names` right away (and across live swaps and seeks), leaving
   * all other tracks at their normal level. Used for per-track mute and solo.
   */
  setMutedTracks(names: Iterable<string>) {
    this.muted = new Set(names);
    this.node?.port.postMessage({ type: "muted", tracks: [...this.muted] });
  }
  setControl(_name: "intensity", value: number) {
    this.intensity = Math.max(0, Math.min(1, value));
    this.node?.port.postMessage({ type: "intensity", value: this.intensity });
  }
  /** Seconds within the loop of the sounding version. */
  position() {
    return this.current;
  }
  /** Passes through the loop completed so far (0 during the first). */
  loops() {
    return this.pass;
  }
  /** True once a one-shot score has rung out. */
  ended() {
    return this.finished;
  }
  /** Version of the score currently sounding: 0 for the loaded score, then LiveUpdate.version. */
  version() {
    return this.active;
  }
  /** Position from which the sounding version starts notes: its start, hand-over or last seek. */
  since() {
    return this.start;
  }
  /** Whether notes already held at since() sound too: after a jump, not after a hand-over. */
  pickedUp() {
    return this.held;
  }
  getAnalyser() {
    return this.analyser;
  }
  private timing(score: ScoreV2) {
    const loop = score.loop !== false;
    return {
      seconds: score.seconds + (loop ? 0 : (score.tail ?? 0)),
      tail: loop ? 0 : (score.tail ?? 0),
      // Replaced engines ring on for their echoes and reverb.
      ring: Math.max(loop ? 0 : (score.tail ?? 0), ringTime(score, 4) + 0.25),
      // Live edits hand over at bar lines.
      bar: barSeconds(score),
      // Each track's written level, which live fader moves (setTrackLevel) are relative to.
      lanes: laneLevels(score),
    };
  }
  private releaseNode() {
    this.cancelLoad?.();
    this.cancelLoad = undefined;
    for (const pending of this.updates.values()) pending.reject(canceled());
    this.updates.clear();
    for (const done of this.seeks.values()) done();
    this.seeks.clear();
    this.tailArrived?.();
    this.tailArrived = undefined;
    this.scores.clear();
    this.start = 0;
    this.held = false;
    this.sent.clear();
    this.node?.port.postMessage({ type: "dispose" });
    this.node?.disconnect();
    this.node?.port.close();
    this.node = undefined;
    this.analyser?.disconnect();
    this.analyser = undefined;
    this.current = 0;
    this.pass = 0;
    this.active = 0;
  }
  /** Frees the engine; `closeContext` false keeps an AudioContext the caller still uses. */
  dispose(closeContext = true) {
    this.releaseNode();
    this.tails?.terminate();
    this.tails = undefined;
    this.tailSent.clear();
    if (closeContext && this.context && this.context.state !== "closed")
      void this.context.close();
    this.context = undefined;
  }
}
