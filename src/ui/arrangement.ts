import {
  intensityGain,
  type SongView as Score,
  type ViewEvent,
} from "./view.ts";
import type { Waveform } from "../backends/waveform.ts";
import type { Prepared, SampleData } from "../backends/assets.ts";
import { clipRegions, type ClipRegion } from "./clip-regions.ts";
import { TrackMixer } from "./mixer.ts";
import { editWindow, type BarWindow } from "./source-edit.ts";

const ROW = 52,
  RULER = 28;

/** Writes timeline edits back into the composition source. */
export interface ArrangementEditing {
  /** The track's bar windows as written in the code; undefined (after reporting why) if not editable. */
  windows(track: string): BarWindow[] | undefined;
  setWindows(track: string, windows: BarWindow[]): boolean;
  /** `current` is the lane's level as it plays now; varying gains are scaled from it. */
  setGain(track: string, gain: number, current: number): boolean;
  /** Why a track cannot be edited from the timeline (not written as a key of song(), …); undefined if it can. */
  locked?(track: string): string | undefined;
}
type DragMode = "move" | "start" | "end";
interface Drag {
  lane: number;
  /** The track grabbed: the code edit goes to it even if the lanes change meanwhile. */
  name: string;
  mode: DragMode;
  index: number;
  windows: BarWindow[];
  preview: BarWindow[];
  x: number;
  pointer: number;
  /** Sent to the code; shown until the recompiled score arrives. */
  committed: boolean;
}
// The slider is perceptual: half travel is gain 0.5, full travel the DSL maximum of 2.
const toGain = (position: number) => 2 * (position / 100) ** 2;
const toPosition = (gain: number) => Math.sqrt(gain / 2) * 100;

/** Rendered pre-master audio lanes, a DOM playhead and live activity lights. */
export class Arrangement {
  editing: ArrangementEditing | undefined;
  /**
   * Called as a lane's gain slider moves, with the level to hear the track at right away;
   * undefined when the preview is dropped and the track plays as written again.
   */
  onLevel: ((track: string, level: number | undefined) => void) | undefined;
  /** Called with a timeline position in seconds when the ruler or empty lane space is clicked. */
  onSeek: ((seconds: number) => void) | undefined;
  /** Called when mute or solo changes which tracks are silenced. */
  onMix:
    ((silenced: ReadonlySet<string>, summary?: string) => void) | undefined;
  private mixer = new TrackMixer();
  private lastSilenced = new Set<string>();
  private drag: Drag | undefined;
  /** Pointer dragging the playhead; the position it shows is sent when it is released. */
  private scrub:
    { pointer: number; seconds: number; moved: boolean } | undefined;
  /** Gain being dragged on a lane slider, previewed before the code is recompiled. */
  private gains: (number | undefined)[] = [];
  /** Per lane: scales a waveform kept from before a gain edit until its new render arrives. */
  private stale: number[] = [];
  private score: Score | undefined;
  private colors: string[] = [];
  private events: ViewEvent[] = [];
  private intensity = 0.7;
  private lit: boolean[] = [];
  private labels: HTMLElement[] = [];
  private ctx: CanvasRenderingContext2D;
  private workers: Worker[] = [];
  // Reserve CPU capacity for the audio thread/editor; never start a worker per track.
  private workerLimit = Math.max(
    1,
    Math.min(4, Math.floor((navigator.hardwareConcurrency || 2) / 2)),
  );
  private finished = new Set<number>();
  private waveforms: (Waveform | undefined)[] = [];
  private clips: ClipRegion[][] = [];
  private request = 0;
  private fingerprint = "";
  /** Score whose waveforms were last requested, and the samples each worker holds. */
  private audio = "";
  private sent: Map<string, SampleData>[] = [];
  private frame = 0;
  /** Request whose waveforms are complete; announced as ready once they are drawn. */
  private complete = -1;
  private observer: ResizeObserver;

  constructor(
    private canvas: HTMLCanvasElement,
    private labelHost: HTMLElement,
    private playhead: HTMLElement,
    private status: HTMLElement,
  ) {
    this.ctx = canvas.getContext("2d")!;
    this.observer = new ResizeObserver(() => this.redraw());
    this.observer.observe(canvas);
    canvas.addEventListener("pointerdown", this.pointerDown);
    canvas.addEventListener("pointermove", this.pointerMove);
    canvas.addEventListener("pointerup", this.pointerUp);
    canvas.addEventListener("pointercancel", this.cancelDrag);
    canvas.addEventListener("lostpointercapture", this.cancelDrag);
  }

  private hit(event: PointerEvent) {
    const score = this.score;
    if (!score || !this.editing) return;
    const rect = this.canvas.getBoundingClientRect(),
      x = event.clientX - rect.left,
      lane = Math.floor((event.clientY - rect.top - RULER) / ROW);
    if (lane < 0 || lane >= score.tracks.length) return;
    const barWidth = this.barWidth(rect.width);
    const clip = this.clips[lane].find(
      (c) => x >= c.start * barWidth - 2 && x <= c.end * barWidth + 2,
    );
    if (!clip) return;
    const left = clip.start * barWidth,
      right = clip.end * barWidth,
      edge = Math.min(6, (right - left) / 4);
    const mode: DragMode =
      x - left < edge ? "start" : right - x < edge ? "end" : "move";
    return { lane, clip, mode, x, barWidth };
  }

  private barWidth(width: number) {
    const score = this.score!;
    return (score.seconds / score.bars / (score.seconds + score.tail)) * width;
  }

  private seconds(event: PointerEvent) {
    const score = this.score!,
      rect = this.canvas.getBoundingClientRect();
    const fraction = (event.clientX - rect.left) / Math.max(1, rect.width);
    return Math.max(0, Math.min(1, fraction)) * (score.seconds + score.tail);
  }

  private pointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || this.drag || this.scrub) return;
    const hit = this.hit(event);
    if (!hit) {
      if (!this.score || !this.onSeek) return;
      event.preventDefault();
      this.canvas.setPointerCapture(event.pointerId);
      const seconds = this.seconds(event);
      this.scrub = { pointer: event.pointerId, seconds, moved: false };
      this.canvas.dataset.dragging = "seek";
      this.onSeek(seconds);
      this.place(seconds, false);
      return;
    }
    const name = this.score!.tracks[hit.lane].name;
    const windows = this.editing!.windows(name);
    if (!windows) return;
    const bars = this.score!.bars;
    // Parts loop; a clip is the bar window in which its track plays. Notes that ring
    // past a window (or a part's rests inside one) make clips and windows differ a
    // little, so the clip belongs to the window it overlaps most.
    const overlap = ([from, to]: BarWindow) =>
      Math.min(hit.clip.end, Math.min(to, bars)) -
      Math.max(hit.clip.start, Math.min(from, bars));
    let index = -1;
    windows.forEach((w, i) => {
      if (
        overlap(w) > 0 &&
        (index < 0 || overlap(w) > overlap(windows[index]!))
      )
        index = i;
    });
    if (index < 0) return;
    event.preventDefault();
    this.canvas.setPointerCapture(event.pointerId);
    this.drag = {
      lane: hit.lane,
      name,
      mode: hit.mode,
      index,
      windows,
      preview: editWindow(windows, index, hit.mode, 0, bars),
      x: hit.x,
      pointer: event.pointerId,
      committed: false,
    };
    this.canvas.dataset.dragging = hit.mode;
    window.addEventListener("keydown", this.escape);
    this.redraw();
  };

  private pointerMove = (event: PointerEvent) => {
    const drag = this.drag,
      scrub = this.scrub;
    if (scrub) {
      if (event.pointerId !== scrub.pointer) return;
      scrub.seconds = this.seconds(event);
      scrub.moved = true;
      this.place(scrub.seconds, false);
      return;
    }
    if (!drag || drag.committed) {
      const hit = this.hit(event);
      this.canvas.style.cursor = !hit
        ? this.onSeek
          ? "pointer"
          : ""
        : hit.mode === "move"
          ? "grab"
          : "ew-resize";
      return;
    }
    if (event.pointerId !== drag.pointer) return;
    const rect = this.canvas.getBoundingClientRect();
    const delta = Math.round(
      (event.clientX - rect.left - drag.x) / this.barWidth(rect.width),
    );
    const preview = editWindow(
      drag.windows,
      drag.index,
      drag.mode,
      delta,
      this.score!.bars,
    );
    if (JSON.stringify(preview) === JSON.stringify(drag.preview)) return;
    drag.preview = preview;
    this.redraw();
  };

  private pointerUp = (event: PointerEvent) => {
    const scrub = this.scrub;
    if (scrub) {
      if (event.pointerId !== scrub.pointer) return;
      this.scrub = undefined;
      delete this.canvas.dataset.dragging;
      if (scrub.moved) this.onSeek?.(scrub.seconds);
      return;
    }
    const drag = this.drag;
    if (!drag || drag.committed || event.pointerId !== drag.pointer) return;
    const unchanged =
      JSON.stringify(drag.preview) ===
      JSON.stringify(
        editWindow(drag.windows, drag.index, drag.mode, 0, this.score!.bars),
      );
    drag.committed = true;
    this.endDrag();
    if (unchanged || !this.editing?.setWindows(drag.name, drag.preview))
      this.clearPending();
    this.redraw();
  };

  private escape = (event: KeyboardEvent) => {
    if (event.key === "Escape") this.cancelDrag();
  };

  private cancelDrag = () => {
    if (this.scrub) {
      this.scrub = undefined;
      delete this.canvas.dataset.dragging;
    }
    if (!this.drag || this.drag.committed) return;
    this.drag = undefined;
    this.endDrag();
    this.redraw();
  };

  private endDrag() {
    delete this.canvas.dataset.dragging;
    window.removeEventListener("keydown", this.escape);
  }

  /** Drop edit previews, e.g. when the edited code does not compile. */
  clearPending() {
    if (this.drag?.committed) this.drag = undefined;
    if (this.gains.some((g) => g !== undefined)) {
      this.gains.forEach(
        (g, i) =>
          g !== undefined &&
          this.onLevel?.(this.score!.tracks[i]!.name, undefined),
      );
      this.gains = [];
      this.score?.tracks.forEach((track, i) => this.showGain(i, track.gain));
    }
    this.redraw();
  }

  private showGain(lane: number, gain: number) {
    const label = this.labels[lane];
    const input = label?.querySelector<HTMLInputElement>(".lane-gain");
    if (!input) return;
    input.value = String(toPosition(gain));
    input.setAttribute("aria-valuetext", `gain ${gain.toFixed(2)}`);
    label.querySelector(".lane-gain-value")!.textContent = gain.toFixed(2);
  }

  /** Disables a lane's slider, with the reason as its tooltip, when the code cannot be edited. */
  private showLocked(lane: number, name: string) {
    const label = this.labels[lane];
    const input = label?.querySelector<HTMLInputElement>(".lane-gain");
    if (!input) return;
    const reason = this.editing
      ? this.editing.locked?.(name)
      : "Timeline editing is not available.";
    input.disabled = reason !== undefined;
    input.title = reason ?? "";
    label.classList.toggle("is-locked", reason !== undefined);
    // A disabled slider shows no tooltip, so the lane header carries the reason too.
    label.title = reason ? `${name}: ${reason}` : name;
    if (reason) label.dataset.locked = reason;
    else delete label.dataset.locked;
  }

  private lanes = "";

  private label(name: string, intensity: number, i: number, colors: string[]) {
    const el = document.createElement("li");
    el.className = "lane-label";
    el.title = name;
    el.style.setProperty("--track-color", colors[i % colors.length]);
    const led = document.createElement("span");
    led.className = "lane-led";
    led.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "lane-name";
    label.textContent = name;
    const number = document.createElement("span");
    number.className = "lane-number";
    number.textContent = String(i + 1).padStart(2, "0");
    el.append(number, label);
    if (intensity > 0) {
      const gate = document.createElement("span");
      gate.className = "lane-gate";
      gate.textContent = `≥${Math.round(intensity * 100)}`;
      gate.title = `Intensity ≥ ${Math.round(intensity * 100)}%`;
      el.append(gate);
    }
    const controls = document.createElement("span");
    controls.className = "lane-controls";
    const mute = document.createElement("button");
    mute.type = "button";
    mute.className = "lane-btn lane-mute";
    mute.textContent = "M";
    mute.setAttribute("aria-pressed", "false");
    mute.setAttribute("aria-label", `Mute ${name}`);
    mute.title = `Mute ${name}`;
    mute.addEventListener("click", () => this.toggleMute(name));
    const solo = document.createElement("button");
    solo.type = "button";
    solo.className = "lane-btn lane-solo";
    solo.textContent = "S";
    solo.setAttribute("aria-pressed", "false");
    solo.setAttribute("aria-label", `Solo ${name}`);
    solo.title = `Solo ${name} (Shift-click to add)`;
    solo.addEventListener("click", (event) =>
      this.toggleSolo(name, event.shiftKey),
    );
    controls.append(mute, solo);
    el.append(led, controls);
    const mix = document.createElement("label");
    mix.className = "lane-mix";
    const gain = document.createElement("input");
    gain.type = "range";
    gain.className = "lane-gain";
    gain.min = "0";
    gain.max = "100";
    gain.step = "any";
    gain.setAttribute("aria-label", `${name} gain`);
    const value = document.createElement("span");
    value.className = "lane-gain-value";
    value.setAttribute("aria-hidden", "true");
    mix.append(gain, value);
    el.append(mix);
    const written = () => this.score!.tracks[i].gain;
    const preview = (next: number) => {
      next = Math.round(Math.max(0, Math.min(2, next)) * 100) / 100;
      this.gains[i] = next;
      this.onLevel?.(name, next);
      this.showGain(i, next);
      this.redraw();
    };
    const commit = () => {
      const next = this.gains[i];
      if (next === undefined || next === written()) return;
      if (!this.editing?.setGain(name, next, written())) this.clearPending();
    };
    gain.addEventListener("input", () => preview(toGain(Number(gain.value))));
    gain.addEventListener("change", commit);
    // Keys step the written gain value, not the perceptual slider position.
    gain.addEventListener("keydown", (event) => {
      const step = event.shiftKey ? 0.1 : 0.01,
        current = this.gains[i] ?? written();
      const next = {
        ArrowLeft: current - step,
        ArrowDown: current - step,
        ArrowRight: current + step,
        ArrowUp: current + step,
        PageDown: current - 0.1,
        PageUp: current + 0.1,
        Home: 0,
        End: 2,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      preview(next);
      commit();
    });
    return el;
  }

  private trackNames(): string[] {
    return this.score?.tracks.map((t) => t.name) ?? [];
  }

  isSilenced(track: string): boolean {
    return this.mixer.isSilenced(track, this.trackNames());
  }

  silencedTracks(): Set<string> {
    return this.mixer.silencedTracks(this.trackNames());
  }

  /** Clear all mute and solo states (e.g. when switching compositions). */
  resetMix() {
    this.mixer.reset();
    this.lastSilenced.clear();
    this.syncMix(true);
  }

  private toggleMute(track: string) {
    const muted = this.mixer.toggleMute(track);
    this.syncMix(true, muted ? `Muted ${track}.` : `Unmuted ${track}.`);
  }

  private toggleSolo(track: string, additive: boolean) {
    const names = this.trackNames();
    const soloed = this.mixer.toggleSolo(track, additive, names);
    const summary = soloed
      ? `Soloed ${track}.`
      : this.mixer.hasSolo(names)
        ? `Unsoloed ${track}.`
        : "Restored mix.";
    this.syncMix(true, summary);
  }

  private syncMix(notify: boolean, summary?: string) {
    const names = this.trackNames();
    const silenced = this.mixer.silencedTracks(names);
    names.forEach((name, i) => {
      const label = this.labels[i];
      if (!label) return;
      const isMuted = this.mixer.isMuted(name);
      const isSoloed = this.mixer.isSoloed(name);
      const isSilenced = silenced.has(name);
      label.classList.toggle("is-muted", isMuted);
      label.classList.toggle("is-soloed", isSoloed);
      label.classList.toggle("is-silenced", isSilenced);
      const mute = label.querySelector<HTMLButtonElement>(".lane-mute");
      if (mute) {
        mute.setAttribute("aria-pressed", String(isMuted));
        mute.title = isMuted ? `Unmute ${name}` : `Mute ${name}`;
      }
      const solo = label.querySelector<HTMLButtonElement>(".lane-solo");
      if (solo) {
        solo.setAttribute("aria-pressed", String(isSoloed));
        solo.title = isSoloed
          ? `Unsolo ${name}`
          : `Solo ${name} (Shift-click to add)`;
      }
      if (isSilenced && this.lit[i]) this.light(i, false);
    });
    this.redraw();
    // A silenced lane gone from the edited code stays silenced: the engine still playing
    // the code before the edit has it until the next bar. Other engines have no such lane.
    for (const name of this.lastSilenced)
      if (!names.includes(name)) silenced.add(name);
    const changed =
      silenced.size !== this.lastSilenced.size ||
      [...silenced].some((name) => !this.lastSilenced.has(name));
    if (notify || changed) {
      this.lastSilenced = silenced;
      this.onMix?.(silenced, summary);
    }
  }

  setScore(score: Score, colors: string[]) {
    const fingerprint = JSON.stringify(score);
    if (this.drag?.committed) this.drag = undefined;
    // A drag begun on another composition's lanes (the view had not caught up) is dropped.
    if (this.drag && score.tracks[this.drag.lane]?.name !== this.drag.name)
      this.cancelDrag();
    if (fingerprint === this.fingerprint) return this.clearPending();
    // Keep each lane's last shape until its new render arrives: edits never blank the view.
    const previous = new Map(
      this.score?.title === score.title
        ? this.score.tracks.map((t, i) => [
            t.name,
            {
              waveform: this.waveforms[i],
              gain: t.gain / (this.stale[i] ?? 1),
            },
          ])
        : [],
    );
    this.gains = [];
    this.fingerprint = fingerprint;
    this.score = score;
    this.colors = colors;
    this.events = [...score.events].sort((a, b) => a.time - b.time);
    this.clips = clipRegions(score);
    this.lit = score.tracks.map(() => false);
    this.waveforms = score.tracks.map((t) => previous.get(t.name)?.waveform);
    // A kept waveform was rendered at the old gain; draw it at the new one meanwhile.
    this.stale = score.tracks.map((t) => {
      const old = previous.get(t.name)?.gain;
      return old && t.gain ? t.gain / old : 1;
    });
    this.canvas.dataset.waveforms = "loading";
    this.canvas.setAttribute("aria-busy", "true");
    if (this.waveforms.some((w) => !w)) this.status.textContent = "Rendering…";
    this.status.title = "";
    // Rebuild lane headers only when the lanes change, so a focused gain slider stays focused.
    const lanes = JSON.stringify(
      score.tracks.map((t, i) => [
        t.name,
        t.intensity,
        colors[i % colors.length],
      ]),
    );
    if (lanes !== this.lanes) {
      this.lanes = lanes;
      this.labels = score.tracks.map((track, i) =>
        this.label(track.name, track.intensity, i, colors),
      );
      this.labelHost.replaceChildren(...this.labels);
    }
    score.tracks.forEach((track, i) => {
      const label = this.labels[i];
      label.dataset.waveform = "loading";
      label.classList.remove("is-sounding");
      label.dataset.clips = String(this.clips[i].length);
      this.showGain(i, track.gain);
      this.showLocked(i, track.name);
    });
    this.setIntensity(this.intensity);
    this.syncMix(false);
    this.setPosition(undefined);
    this.finished.clear();
    this.request++;
    this.audio = "";
  }

  /**
   * Render the lanes' waveforms from the score as it will play, with its samples. Called
   * after setScore once the samples are loaded.
   */
  setAudio(prepared: Pick<Prepared, "score" | "samples">) {
    const score = prepared.score;
    const fingerprint = JSON.stringify(score);
    if (fingerprint === this.audio || !this.score) return;
    if (score.tracks.length !== this.score.tracks.length) return;
    this.audio = fingerprint;
    this.finished.clear();
    const id = ++this.request;
    while (
      this.workers.length < Math.min(this.workerLimit, score.tracks.length)
    ) {
      const index = this.workers.length;
      const worker = new Worker(
        new URL("../../web/waveform.worker.ts", import.meta.url),
        { type: "module", name: `waveform-${index}` },
      );
      this.workers.push(worker);
      this.sent.push(new Map());
      worker.onmessage = ({ data }) => {
        if (data.id !== this.request) return;
        if (data.error) return this.failed(data.error);
        if (data.done) {
          this.finished.add(index);
          if (this.finished.size === this.workers.length)
            this.complete = data.id;
        } else {
          this.waveforms[data.track] = {
            min: data.min,
            max: data.max,
            peak: data.peak,
          };
          this.stale[data.track] = 1;
          this.labels[data.track].dataset.waveform = "ready";
          this.labels[data.track].dataset.peak = String(data.peak);
          this.status.textContent = `Rendering… ${this.waveforms.filter(Boolean).length}/${this.labels.length}`;
        }
        this.redraw();
      };
      worker.onerror = (event) => {
        if (this.workers.includes(worker))
          this.failed(event.message || "The waveform renderer failed.");
      };
    }
    this.canvas.dataset.workers = String(this.workers.length);
    this.workers.forEach((worker, index) => {
      // Stable assignment keeps unchanged stems and their samples in the same worker's cache.
      // Send even empty partitions so all workers cancel an obsolete score.
      const tracks = score.tracks.flatMap((_, track) =>
        track % this.workers.length === index ? [track] : [],
      );
      // Each worker keeps the samples it was sent; only new ones travel.
      const sent = this.sent[index]!;
      const samples: Record<string, SampleData> = {};
      for (const [id, pcm] of Object.entries(prepared.samples))
        if (sent.get(id) !== pcm) {
          samples[id] = pcm;
          sent.set(id, pcm);
        }
      worker.postMessage({
        id,
        score,
        samples,
        tracks,
        cacheLimit: Math.floor((8 * 1024 * 1024) / this.workerLimit),
      });
    });
  }

  private failed(message: string) {
    this.stopWorkers();
    this.fingerprint = "";
    this.canvas.dataset.waveforms = "error";
    this.canvas.setAttribute("aria-busy", "false");
    this.status.textContent = "Waveforms unavailable";
    this.status.title = message;
    this.redraw();
  }

  private redraw() {
    if (!this.frame)
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.draw();
        // Only report "ready" once the finished waveforms are on the canvas.
        if (this.complete === this.request) {
          this.complete = -1;
          this.canvas.dataset.waveforms = "ready";
          this.canvas.setAttribute("aria-busy", "false");
          this.status.textContent = "";
        }
      });
  }

  dispose() {
    this.stopWorkers();
    this.observer.disconnect();
    cancelAnimationFrame(this.frame);
  }

  private stopWorkers() {
    this.request++;
    this.workers.forEach((worker) => worker.terminate());
    this.workers = [];
    this.sent = [];
    this.audio = "";
    this.finished.clear();
  }

  setIntensity(value: number) {
    this.intensity = value;
    this.score?.tracks.forEach((track, i) =>
      this.labels[i]?.classList.toggle(
        "is-gated",
        intensityGain(track.intensity, value) < 0.05,
      ),
    );
    this.redraw();
  }

  /**
   * Undefined hides the playhead. `live` lights the lanes sounding at the position; pass
   * false for a parked playhead.
   */
  setPosition(position: number | undefined, live = true) {
    // While the playhead is dragged it follows the pointer, not the audio.
    if (this.scrub && position !== undefined) return;
    this.place(position, live);
  }

  private place(position: number | undefined, live: boolean) {
    const score = this.score;
    if (!score || position === undefined) {
      this.playhead.hidden = true;
      this.lit.forEach((on, i) => on && this.light(i, false));
      return;
    }
    this.playhead.hidden = false;
    const fraction = Math.min(
      1,
      Math.max(0, position / (score.seconds + score.tail)),
    );
    this.playhead.style.transform = `translateX(${fraction * this.canvas.clientWidth}px)`;
    const now = score.tracks.map(() => false);
    let lo = 0,
      hi = this.events.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      this.events[mid].time < position - 4 ? (lo = mid + 1) : (hi = mid);
    }
    for (
      let i = lo;
      i < this.events.length && this.events[i].time <= position;
      i++
    ) {
      const e = this.events[i];
      if (position < e.time + Math.max(e.duration, 0.09)) now[e.track] = true;
    }
    now.forEach((on, i) => {
      const waveform = this.waveforms[i];
      if (waveform) {
        const bin = Math.floor(
          (position / (score.seconds + score.tail)) * waveform.min.length,
        );
        on =
          bin >= 0 &&
          bin < waveform.min.length &&
          Math.max(-waveform.min[bin], waveform.max[bin]) > 0.0001;
      }
      on &&= live;
      on &&= intensityGain(score.tracks[i].intensity, this.intensity) >= 0.05;
      on &&= !this.isSilenced(score.tracks[i].name);
      if (on !== this.lit[i]) this.light(i, on);
    });
  }

  private light(track: number, on: boolean) {
    this.lit[track] = on;
    this.labels[track]?.classList.toggle("is-sounding", on);
  }

  draw() {
    const score = this.score;
    if (!score) return;
    const width = this.canvas.getBoundingClientRect().width,
      height = RULER + score.tracks.length * ROW,
      ratio = Math.max(1, devicePixelRatio || 1);
    if (!width) return;
    if (
      this.canvas.width !== Math.round(width * ratio) ||
      this.canvas.height !== Math.round(height * ratio)
    ) {
      this.canvas.width = Math.round(width * ratio);
      this.canvas.height = Math.round(height * ratio);
      this.canvas.style.height = `${height}px`;
    }
    const ctx = this.ctx;
    // Match the actual backing store, including fractional CSS widths and high-DPI screens.
    const scaleX = this.canvas.width / width,
      scaleY = this.canvas.height / height;
    ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const styles = getComputedStyle(this.canvas);
    ctx.font = `10px ${styles.getPropertyValue("--mono") || "monospace"}`;
    ctx.textBaseline = "middle";
    const duration = score.seconds + score.tail;
    const barWidth = (score.seconds / score.bars / duration) * width;
    const songEnd = (score.seconds / duration) * width;
    // Drawn straight on the panel: neutral grays from the theme, no frames or bands.
    const muted = styles.getPropertyValue("--muted") || "#a0a0a6",
      dim = styles.getPropertyValue("--dim") || "#77777e";
    const labelEvery = 2 ** Math.ceil(Math.log2(Math.max(1, 34 / barWidth)));
    for (let bar = 0; bar <= score.bars; bar++) {
      const x = Math.floor(bar * barWidth) + 0.5;
      if (bar === 0) {
        // No line at the left edge: it would read as a border beside the lane headers.
        ctx.fillStyle = muted;
        ctx.fillText("1", x + 4, RULER / 2 + 2);
        continue;
      }
      // Four-bar phrases carry the grid; single bars are barely there.
      ctx.strokeStyle =
        bar % 4 === 0 ? "rgb(255 255 255 / .07)" : "rgb(255 255 255 / .025)";
      ctx.beginPath();
      ctx.moveTo(x, RULER);
      ctx.lineTo(x, height);
      ctx.stroke();
      if (bar % labelEvery === 0 && bar < score.bars) {
        ctx.fillStyle = bar % 4 === 0 ? muted : dim;
        ctx.fillText(String(bar + 1), x + 4, RULER / 2 + 2);
      }
    }
    if (score.tail > 0) {
      ctx.strokeStyle = "rgb(255 255 255 / .16)";
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(songEnd, RULER);
      ctx.lineTo(songEnd, height);
      ctx.stroke();
      ctx.setLineDash([]);
      if (width - songEnd > 30) {
        ctx.fillStyle = dim;
        ctx.fillText("TAIL", songEnd + 5, RULER / 2 + 2);
      }
    }
    score.tracks.forEach((track, lane) => {
      const top = RULER + lane * ROW;
      const clipTop = top + 4,
        clipHeight = ROW - 7;
      const waveTop = clipTop + 2,
        center = clipTop + clipHeight / 2,
        amplitude = clipHeight / 2 - 3;
      const gain = intensityGain(track.intensity, this.intensity);
      const gated = gain < 0.05 || this.isSilenced(track.name);
      const preview = this.gains[lane];
      const level =
        (this.stale[lane] ?? 1) *
        (preview === undefined || !track.gain ? 1 : preview / track.gain);
      const color = this.colors[lane % this.colors.length];
      const waveform = this.waveforms[lane];
      const shape =
        waveform &&
        waveformShape(waveform, width, center, amplitude, gain * level, scaleX);
      const paintCenter = (alpha: number, left = 0, right = width) => {
        // One physical pixel, independent of whether this lane has audible samples.
        ctx.fillStyle = color;
        ctx.globalAlpha = alpha;
        ctx.fillRect(
          left,
          Math.round(center * scaleY) / scaleY,
          right - left,
          1 / scaleY,
        );
        ctx.globalAlpha = 1;
      };
      const paintWaveform = (alpha: number, left = 0, right = width) => {
        if (!shape) return;
        ctx.save();
        ctx.beginPath();
        ctx.rect(left, waveTop, right - left, clipTop + clipHeight - waveTop);
        ctx.clip();
        ctx.fillStyle = color;
        ctx.globalAlpha = alpha;
        ctx.fill(shape);
        ctx.restore();
      };
      // Tails beyond the clips (releases, delay, reverb) stay visible, quieter.
      paintCenter(gated ? 0.05 : 0.1);
      paintWaveform(gated ? 0.12 : 0.28);
      for (const clip of this.clips[lane]) {
        const left = Math.round(clip.start * barWidth) + 1;
        const right = Math.round(Math.min(width, clip.end * barWidth)) - 1;
        const clipWidth = right - left;
        if (clipWidth <= 0) continue;
        // A clip is a quiet tinted block: no border, no header band.
        ctx.fillStyle = color;
        ctx.globalAlpha = gated ? 0.04 : 0.09;
        ctx.beginPath();
        ctx.roundRect(left, clipTop, clipWidth, clipHeight, 3);
        ctx.fill();
        ctx.globalAlpha = 1;
        if (clipWidth > 2) {
          paintCenter(gated ? 0.12 : 0.3, left, right);
          paintWaveform(gated ? 0.3 : 1, left, right);
        }
        if (!waveform && clipWidth > 80) {
          ctx.fillStyle = dim;
          ctx.fillText(
            this.canvas.dataset.waveforms === "error"
              ? "unavailable"
              : "loading…",
            left + 6,
            center,
          );
        }
      }
      if (this.drag?.lane === lane) {
        // Dim the current clips and outline the bars this track will play after the edit.
        ctx.fillStyle = styles.getPropertyValue("--surface") || "#121214";
        ctx.globalAlpha = 0.65;
        ctx.fillRect(0, top + 1, width, ROW - 1);
        for (const [from, to] of this.drag.preview) {
          const left = Math.round(from * barWidth) + 1,
            right = Math.round(Math.min(to, score.bars) * barWidth) - 1;
          ctx.fillStyle = color;
          ctx.globalAlpha = 0.22;
          ctx.beginPath();
          ctx.roundRect(left, clipTop, right - left, clipHeight, 3);
          ctx.fill();
          ctx.globalAlpha = 1;
          ctx.strokeStyle = color;
          ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.roundRect(
            left + 0.5,
            clipTop + 0.5,
            right - left - 1,
            clipHeight - 1,
            3,
          );
          ctx.stroke();
          ctx.setLineDash([]);
          if (right - left > 40) {
            ctx.fillStyle = color;
            ctx.fillText(
              `${from + 1}–${Math.min(to, score.bars)}`,
              left + 6,
              center,
            );
          }
        }
      }
    });
    ctx.globalAlpha = 1;
  }
}

/** Connected extrema envelope: Canvas antialiases its edges instead of stacking pixel columns. */
function waveformShape(
  waveform: Waveform,
  width: number,
  center: number,
  height: number,
  gain: number,
  pixelRatio: number,
): Path2D {
  // Reuse the coarse audio bins. Only drawing resolution follows the display density.
  const count = Math.min(waveform.min.length, Math.ceil(width * pixelRatio));
  const upper = new Float32Array(count),
    lower = new Float32Array(count);
  const amplitude = (v: number) => Math.sqrt(Math.min(1, v * gain)) * height;
  for (let x = 0; x < count; x++) {
    const from = Math.floor((x * waveform.min.length) / count);
    const to = Math.min(
      waveform.min.length,
      Math.ceil(((x + 1) * waveform.min.length) / count),
    );
    let low = 0,
      high = 0;
    for (let bin = from; bin < to; bin++) {
      low = Math.min(low, waveform.min[bin]);
      high = Math.max(high, waveform.max[bin]);
    }
    upper[x] = center - amplitude(high);
    lower[x] = center + amplitude(-low);
  }
  const shape = new Path2D();
  shape.moveTo(0, upper[0]);
  for (let x = 0; x < count; x++)
    shape.lineTo(((x + 0.5) * width) / count, upper[x]);
  shape.lineTo(width, upper[count - 1]);
  shape.lineTo(width, lower[count - 1]);
  for (let x = count - 1; x >= 0; x--)
    shape.lineTo(((x + 0.5) * width) / count, lower[x]);
  shape.lineTo(0, lower[0]);
  shape.closePath();
  return shape;
}
