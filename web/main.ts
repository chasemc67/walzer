import "./style.css";
import {
  WasmPlayer,
  exportTail,
  wasmModule,
  type LiveUpdate,
} from "../src/backends/wasm.ts";
import {
  AssetLoader,
  packedScore,
  prepareScore,
  decodeWithWebAudio,
  type LoadProgress,
  type Prepared,
} from "../src/backends/assets.ts";
import { checkCompiled, type CompiledScore } from "../src/score/check.ts";
import { sampleMaps, samplePacks } from "../src/score/packs.ts";
import {
  OPT_IN,
  isUnverifiedSource,
  type GatedPack,
} from "../src/score/opt-in.ts";
import {
  loadSampleMaps,
  loadSamplePacks,
  missingSampleMaps,
} from "../src/score/load-packs.ts";
import { intensityGain, songView, type SongView } from "../src/ui/view.ts";
import { createEditor, type SourceSnapshot } from "../src/ui/editor.ts";
import { Visualizer } from "../src/ui/visualizer.ts";
import { Arrangement } from "../src/ui/arrangement.ts";
import {
  setTrackGain,
  setTrackWindows,
  trackEditable,
  trackWindows,
  type SourceChange,
} from "../src/ui/source-edit.ts";
import { TapeTransport } from "../src/ui/transport.ts";
import { examples, exampleById, modelName, songs } from "../src/ui/examples.ts";
import { IntensitySlider } from "../src/ui/intensity.ts";
import { edgeBlur, scrollBlur } from "../src/ui/blur.ts";
import { SandboxedCompiler } from "./sandbox.ts";
import { audioFolder } from "./audio.ts";
import { icons } from "./icons.ts";
import { setPlayback } from "../src/ui/notation-help.ts";

// Full-color track inks on near-black, stepping round the hue circle so neighbors differ.
const colors = [
  "#f06262", // red
  "#e9cb47", // yellow
  "#82d64e", // green
  "#3fd3a6", // teal
  "#4cabf2", // sky
  "#8f78f4", // violet
  "#e25fd2", // magenta
  "#f5944a", // orange
  "#c4e04a", // lime
  "#5f86f2", // blue
];
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const mod = mac ? "⌘" : "Ctrl";
const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const app = document.querySelector<HTMLDivElement>("#app")!;
app.innerHTML = `
  <div class="shell">
  <header class="topbar">
    <a class="brand" href="${import.meta.env.BASE_URL}" aria-label="Walzer, reload">
      <img class="brand-wordmark" src="${import.meta.env.BASE_URL}brand/walzer.svg" alt="Walzer" width="2160" height="536" />
    </a>
    <button id="open-library" class="library-button" aria-haspopup="dialog" aria-controls="library" aria-keyshortcuts="O" title="Compositions (O)">
      ${icons.library}
      <span class="library-current"><span class="library-title" id="library-title">Compositions</span></span>
      ${icons.caret}
    </button>
    <div class="topbar-actions">
      <details class="shortcuts">
        <summary aria-label="Keyboard shortcuts">${icons.shortcuts}<span class="summary-text">Shortcuts</span></summary>
        <div class="shortcuts-panel" role="group" aria-label="Keyboard shortcuts">
          <dl>
            <div><dt><kbd>${mod}</kbd><kbd>↵</kbd></dt><dd>Play / restart</dd></div>
            <div><dt><kbd>Space</kbd></dt><dd>Play / pause</dd></div>
            <div><dt><kbd>${mod}</kbd><kbd>.</kbd></dt><dd>Stop</dd></div>
            <div><dt><kbd>←</kbd><kbd>→</kbd> <kbd>Home</kbd></dt><dd>Step bar / start</dd></div>
            <div><dt><kbd>Ctrl</kbd><kbd>Space</kbd></dt><dd>Autocomplete</dd></div>
            <div><dt><kbd>${mod}</kbd><kbd>F</kbd></dt><dd>Find</dd></div>
            <div><dt><kbd>${mod}</kbd><kbd>Z</kbd> / <kbd>${mod}</kbd><kbd>⇧</kbd><kbd>Z</kbd></dt><dd>Undo / redo</dd></div>
            <div><dt><kbd>O</kbd></dt><dd>Compositions</dd></div>
            <div><dt><kbd>E</kbd></dt><dd>Show / hide code</dd></div>
          </dl>
        </div>
      </details>
      <button id="open-credits" class="header-link" type="button" aria-haspopup="dialog" aria-controls="credits" aria-label="Credits" title="Credits">${icons.credits}<span class="summary-text">Credits</span></button>
      <a class="header-link" href="https://github.com/DominikScholz/walzer" target="_blank" rel="noreferrer" aria-label="Walzer on GitHub" title="GitHub">${icons.github}<span class="summary-text">GitHub</span></a>
      <div class="exports" role="group" aria-label="Export">
        <button id="export-wav" class="text-button export" aria-label="Export WAV" title="Export WAV">${icons.download}<span>WAV</span></button>
        <button id="export-score" class="text-button export" aria-label="Export JSON" title="Export JSON">${icons.download}<span>JSON</span></button>
      </div>
    </div>
  </header>
  <dialog id="library" class="library-modal" aria-labelledby="library-label">
    <div class="library-head">
      <h2 class="label" id="library-label">Compositions</h2>
      <button id="close-library" class="icon-button" aria-label="Close compositions" title="Close (Esc)">${icons.close}</button>
    </div>
    <div class="library-body">
      <nav class="library" aria-label="Compositions">
      <ul class="example-list">${songs
        .map(
          (song) =>
            `<li class="song" style="--example:${song.color}"><button class="song-head" data-song="${song.id}" aria-label="${escapeHtml(`${song.title}, a random version`)}" title="Open a random version"><strong>${escapeHtml(song.title)}</strong><span class="example-kind">${escapeHtml(song.kind)}</span></button><span class="versions" role="group" aria-label="${escapeHtml(song.title)} versions">${song.versions
              .map(
                (e) =>
                  `<button class="version" data-example="${e.id}" aria-pressed="false" aria-label="${escapeHtml(`${song.title} by ${modelName(e.model)}`)}">${escapeHtml(modelName(e.model))}</button>`,
              )
              .join("")}</span></li>`,
        )
        .join("")}</ul>
      </nav>
      <section class="reference" aria-labelledby="reference-label">
        <h2 class="label" id="reference-label">Syntax</h2>
        <div class="reference-body">
          <h3>A song</h3>
          <pre><code>import { degree, note, song, sound } from <i>"walzerjs"</i>;
const <b>kick</b> = sound(<i>"kick*4"</i>).gain(.9);
const <b>bass</b> = note(<i>"&lt;c2 eb2 g1 bb1&gt;*4"</i>)
  .sound(<i>"sawtooth"</i>).lpf(600);
const <b>lead</b> = degree(<i>"0 2 4 7"</i>).scale(<i>"C4:minor"</i>);
export default song(
  { title: <i>"Tide"</i>, bpm: 120, bars: 8 },
  { kick, bass, 0.5: { lead } });</code></pre>
          <p>Tracks are parts by name; a number groups the tracks that enter at that intensity. One round of a string is one bar.</p>
          <h3>Notation</h3>
          <pre><code>sound(<i>"kick ~ snare [hh hh]"</i>)  <em>// steps, rest, group</em>
note(<i>"&lt;c3 e3&gt; g3"</i>)          <em>// one per bar</em>
sound(<i>"kick*2 hh!3 cp@2 sd?"</i>)  <em>// faster, repeat, weight, maybe</em>
sound(<i>"kick(3,8), [hh | oh]*4"</i>) <em>// rhythm, together, choice</em>
degree(<i>"0..7"</i>)                  <em>// range</em>
degree(<i>"[0 2 4 7 4]%8"</i>)         <em>// stepped cycling</em>
sound(<i>"hh:3 _ sd sd"</i>)          <em>// variant 3, hold</em></code></pre>
          <p><code>~</code>, <code>-</code> or <code>.</code> rest, <code>_</code> hold. Hover a string for its grid.</p>
          <h3>Sound</h3>
          <pre><code>.sound(<i>"grand"</i>).gain(<i>"0.6 0.4"</i>)
.lpf(sine.slow(8).range(400, 2000))
.adsr(.01, .2, .5, .3).delay(.25, .125, .4)
.room(.3).pan(<i>"&lt;0.3 0.7&gt;"</i>)</code></pre>
          <p>Numbers, notation strings or signals, read when each note starts.</p>
          <h3>Harmony</h3>
          <pre><code>chord(<i>"&lt;Cmaj7 A7 Dm7 G7&gt;"</i>).voicing()
chord(<i>"&lt;Am F&gt;"</i>).arp(<i>"0 1 2 1"</i>)
degree(<i>"0 2 4 7"</i>).scale(<i>"D4:minor"</i>)</code></pre>
          <h3>Arrangement</h3>
          <pre><code>note(<i>"a4 c5"</i>).during(<i>"4-8"</i>)
chord(<i>"&lt;Am F&gt;"</i>).duck(.4, .18)   <em>// dips with the kick</em></code></pre>
          <h3>Sounds</h3>
          <p>Bundled: <code>kick snare hh oh cp rim</code> and more. On demand: <code>gm_*</code>, VCSL. <code>samples('github:…')</code> loads a sample map.</p>
          <p><b>Opt-in packs:</b> Dirt-Samples names and <code>.bank()</code> drum machines play only after <code>samples('github:tidalcycles/dirt-samples')</code> or <code>samples('github:geikha/tidal-drum-machines')</code>. Neither pack has a verified license: they are fetched at runtime, so do not ship them.</p>
        </div>
      </section>

    </div>
  </dialog>
  <main class="studio" id="studio">
    <section class="editor-pane panel" aria-labelledby="filename">
      <div class="pane-bar">
        <button id="code-toggle" class="icon-button code-toggle" aria-expanded="true" aria-controls="editor-host" aria-keyshortcuts="E" aria-label="Hide code" title="Hide code (E)">${icons.sidebar}</button>
        <span class="file"><span id="filename">composition.music.js</span><span id="dirty" class="dirty" hidden>edited</span></span>
        <span class="pane-tools">
          <span id="compile-state" class="compile-state" data-state="idle" aria-live="off"></span>
          <span class="history" role="group" aria-label="History">
            <button id="undo" class="text-button icon-only" aria-label="Undo" aria-keyshortcuts="${mac ? "Meta+Z" : "Control+Z"}" title="Undo (${mod}+Z)" disabled>${icons.undo}</button>
            <button id="redo" class="text-button icon-only" aria-label="Redo" aria-keyshortcuts="${mac ? "Meta+Shift+Z" : "Control+Shift+Z Control+Y"}" title="Redo (${mod}+Shift+Z)" disabled>${icons.redo}</button>
          </span>
          <button id="revert" class="text-button" hidden>Revert</button>
        </span>
      </div>
      <div id="editor-host" class="editor-host"></div>
      <div id="editor-error" class="editor-error" hidden></div>
    </section>

    <section class="arrangement panel" aria-label="Arrangement">
      <span id="waveform-status" class="sr-only" role="status"></span>
      <span id="note-count" class="sr-only"></span>
      <div class="arr-body">
        <ol id="track-labels" class="lanes" aria-label="Tracks"></ol>
        <div class="roll-wrap"><canvas id="roll" role="img" aria-label="Arrangement timeline"></canvas><div id="playhead" class="playhead" hidden></div></div>
      </div>
    </section>

    <section class="deck-tape panel" aria-labelledby="title">
      <div class="tape-head">
        <div class="tape-title">
          <h1 id="title" class="sr-only">Loading…</h1>
          <dl class="metrics">
            <div><dt>BPM</dt><dd id="tempo">–</dd></div>
            <div><dt>Bars</dt><dd id="bars">–</dd></div>
            <div><dt>Tracks</dt><dd id="tracks">–</dd></div>
            <div class="metric-bare"><dd id="duration">0:00</dd></div>
            <div class="metric-loop" data-empty="true"><dt>Loop</dt><dd id="loop-count">–</dd></div>
          </dl>
        </div>
        <span class="tape-live" aria-hidden="true"></span>
      </div>
      <div class="tape-main">
        <div class="reel-slot" id="reel-left"></div>
        <div class="tape-center">
          <div class="clock" role="timer" aria-label="Playback position"><span id="position">0:00</span><span class="clock-frac" id="position-frac" aria-hidden="true">.00</span></div>
          <div class="beat-row"><div class="beat-ticks" id="beat-ticks" aria-hidden="true"></div><span class="bar-beat" aria-label="Bar and beat"><span aria-hidden="true">Bar </span><span id="bar-beat">01.1</span></span></div>
          <div class="transport" role="group" aria-label="Transport">
            <button id="stop" class="transport-button stop" aria-label="Stop playback" aria-keyshortcuts="Control+. Meta+." title="Stop">${icons.stop}</button>
            <button id="play" class="transport-button play" aria-keyshortcuts="Control+Enter Meta+Enter"><span class="play-icon" aria-hidden="true">${icons.play}${icons.pause}${icons.loading}</span><span class="play-label">Play</span></button>
          </div>
        </div>
        <div class="reel-slot" id="reel-right"></div>
      </div>
      <div class="intensity">
        <div class="intensity-head">
          <label class="label" for="intensity">Intensity</label>
          <output id="intensity-value" for="intensity">70<span>%</span></output>
        </div>
        <div class="slider">
          <input id="intensity" type="range" min="0" max="100" value="70" title="Double-click to reset" />
          <div class="slider-marks" id="intensity-marks"></div>
        </div>
      </div>
    </section>

    <section class="display panel" aria-label="Audio display">
      <div class="display-body">
        <div class="viz" id="viz">
          <canvas id="viz-static" aria-hidden="true"></canvas>
          <canvas id="viz-live" role="img" aria-label="Audio display"></canvas>
        </div>
        <div class="viz-meter" aria-hidden="true">
          <span class="meter-label">Out</span>
          <span class="meter"><span id="viz-meter-fill"></span></span>
          <span id="viz-db">−∞ dB</span>
        </div>
      </div>
    </section>
  </main>
  <p id="status" class="sr-only" role="status" aria-live="polite"></p>
  <dialog id="credits" class="library-modal credits-modal" aria-labelledby="credits-label">
    <div class="library-head">
      <h2 class="label" id="credits-label">Credits</h2>
      <button id="close-credits" class="icon-button" aria-label="Close credits" title="Close (Esc)">${icons.close}</button>
    </div>
    <div class="credits-body">
      <p class="credits-copyright">Copyright © 2026 Dominik Scholz · MIT</p>
      <p>Walzer's own code, example songs and sounds are <strong>MIT</strong> licensed. Third-party parts keep their licenses: the <code>z_*</code> synth ported from ZzFX (MIT) and the sounds below.</p>
      <h3>Sounds</h3>
      <dl class="credits-list">
        <div><dt><a href="https://github.com/tidalcycles/uzu-drumkit" target="_blank" rel="noreferrer">uzu-drumkit</a></dt><dd>drum kit</dd><dd class="credits-license">Unlicense</dd></div>
        <div><dt><a href="https://vis.versilstudios.com/vcsl.html" target="_blank" rel="noreferrer">VCSL</a></dt><dd>piano, vibes, harp, marimba, timpani</dd><dd class="credits-license">CC0</dd></div>
        <div><dt><a href="https://github.com/sonic-pi-net/sonic-pi" target="_blank" rel="noreferrer">Sonic Pi</a> · Freesound</dt><dd>drums, cymbals, toms</dd><dd class="credits-license">CC0</dd></div>
        <div><dt><a href="https://freesound.org/people/f-r-a-g-i-l-e/" target="_blank" rel="noreferrer">f-r-a-g-i-l-e</a> · Freesound</dt><dd>vocal chops</dd><dd class="credits-license">CC0</dd></div>
        <div><dt><a href="https://github.com/felixroos/webaudiofontdata" target="_blank" rel="noreferrer">FluidR3 · webaudiofontdata</a></dt><dd>GM instruments (<code>gm_*</code>)</dd><dd class="credits-license">MIT</dd></div>
      </dl>
      <p class="credits-note">Dirt-Samples and the drum machines pack are opt-in: they play only in a song that loads them with <code>samples('github:…')</code>, straight from GitHub; Walzer never ships them, does not write them to its sample cache and requests them with <code>no-store</code>. Neither has a verified license, so do not ship them or exports that contain them.</p>
      <h3>Software</h3>
      <p>CodeMirror, Lezer, Tonal, Phosphor, fundsp, RustFFT, serde (MIT / Apache-2.0 / Zlib).</p>
      <p><a href="${import.meta.env.BASE_URL}THIRD_PARTY_NOTICES.txt" target="_blank" rel="noreferrer">Third-party notices</a></p>
    </div>
  </dialog>
  </div>`;

const $ = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const play = $<HTMLButtonElement>("play"),
  studio = $("studio"),
  intensityInput = $<HTMLInputElement>("intensity");

// The open song, the intensity and the unsaved edits outlive a reload (#10). Each draft
// keeps the example source it was edited from, so a changed example (a new release of
// the hosted page, a file rewritten on the dev server) is not hidden behind an old draft.
const sessionKey = "walzer:session";
interface Session {
  exampleId?: unknown;
  intensity?: unknown;
  drafts?: Record<string, { text?: unknown; base?: unknown }>;
}
function loadSession(): Session {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(sessionKey) ?? "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}
const session = loadSession();
/** The song the editor opens with: the one open before a reload, else the first. */
function startExample() {
  const id = session.exampleId;
  if (typeof id === "string" && exampleById(id)) return id;
  return examples[0]?.id ?? "composition";
}
const savedIntensity = session.intensity;

let score: SongView | undefined,
  player: WasmPlayer | undefined,
  playing = false,
  // Held in place: still a live session, so edits and seeks apply to it.
  paused = false,
  loading = false,
  // Where Play starts while stopped (seconds within the loop); set by clicking the timeline.
  cue = 0,
  intensity =
    typeof savedIntensity === "number" &&
    savedIntensity >= 0 &&
    savedIntensity <= 1
      ? savedIntensity
      : 0.7,
  currentExample = startExample(),
  generation = 0,
  lastClock = "",
  lastLoop = "";
let renderWorker: Worker | undefined, audioContext: AudioContext | undefined;
const drafts = new Map<string, string>();
for (const [id, draft] of Object.entries(session.drafts ?? {})) {
  const base = exampleById(id)?.source;
  if (
    base !== undefined &&
    draft?.base === base &&
    typeof draft.text === "string"
  )
    drafts.set(id, draft.text);
}
function saveSession() {
  const saved: Session["drafts"] = {};
  for (const [id, text] of drafts)
    saved[id] = { text, base: exampleById(id)?.source };
  try {
    localStorage.setItem(
      sessionKey,
      JSON.stringify({ exampleId: currentExample, intensity, drafts: saved }),
    );
  } catch {}
}

type StatusKind = "idle" | "busy" | "playing" | "error";
const status = (text: string, kind: StatusKind = "idle") => {
  $("status").textContent = text;
  $("status").classList.toggle("error", kind === "error");
  document.body.dataset.state = kind;
};
const time = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60)
    .toString()
    .padStart(2, "0")}`;
const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
/** The compiler's warnings, shortened for the status line (all of them in its tooltip). */
function warningText(warnings: readonly string[]) {
  $("status").title = warnings.join("\n");
  if (!warnings.length) return "";
  return ` ⚠ ${warnings[0]}${warnings.length > 1 ? ` (+${warnings.length - 1} more)` : ""}`;
}

/* ---------- Samples: fetched on demand, decoded once per session ---------- */

// Samples are fetched when a song needs them (from web/audio.ts's folder) and kept in
// Cache Storage across visits.
const loader = new AssetLoader({
  base: import.meta.env.BASE_URL,
  decode: decodeWithWebAudio,
  cache: "walzer-samples",
  audio: audioFolder,
});
const progressText = (p: LoadProgress) =>
  `Loading samples… ${p.done}/${p.total}${p.bytes > 1e6 ? ` · ${(p.bytes / 1e6).toFixed(1)} MB` : ""}`;
/**
 * The score with its samples. Samples that fail to load are dropped with their events, so
 * the rest still plays; `report` shows progress for samples fetched from the network.
 */
async function withSamples(
  compiled: CompiledScore,
  report?: (text: string) => void,
  ids?: string[],
): Promise<Prepared> {
  let shown = false;
  const started = performance.now();
  const loaded = await loader.load(compiled.sources, ids, (p) => {
    // Bundled files arrive at once; only network loads that take a moment are announced.
    if (!report || !p.remote || p.done === p.total) return;
    if (shown || performance.now() - started > 150) {
      shown = true;
      report(progressText(p));
    }
  });
  const prepared = prepareScore(compiled, loaded);
  if (prepared.missing.length)
    console.warn("Samples not loaded:", prepared.failed);
  return prepared;
}
/**
 * The song's samples in the order it first plays them from `from` seconds, and those it
 * plays within `ahead` seconds: playback waits only for these.
 */
function firstUse(compiled: CompiledScore, from: number, ahead: number) {
  const { score, sources } = compiled;
  const length = score.seconds;
  const wait = new Map<string, number>();
  for (const e of score.events) {
    const src = e.src as { sample?: string; wavetable?: string };
    const id = src.sample ?? src.wavetable;
    if (!id || !sources[id]) continue;
    const after = (((e.t - from) % length) + length) % length;
    if (!(wait.get(id)! <= after)) wait.set(id, after);
  }
  const order = [...wait].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  for (const id of Object.keys(sources)) if (!wait.has(id)) order.push(id);
  return { order, soon: order.filter((id) => wait.get(id)! < ahead) };
}
/** A note for exports whose audio includes sources without a verified licence. */
function unverifiedText(prepared: Prepared) {
  const names = Object.entries(prepared.score.assets ?? {})
    .filter(
      ([id, asset]) =>
        prepared.samples[id] &&
        isUnverifiedSource({ license: asset.license ?? "" }, id),
    )
    .map(([, asset]) => asset.name);
  if (!names.length) return "";
  const shown = names.slice(0, 3).join(", ") + (names.length > 3 ? ", …" : "");
  return ` It contains audio without a verified licence (${shown}): do not share or ship it.`;
}
function missingText(prepared: Prepared) {
  const names = prepared.missing;
  if (!names.length) return "";
  const shown = names.slice(0, 3).join(", ") + (names.length > 3 ? ", …" : "");
  return ` Could not load ${plural(names.length, "sample")} (${shown}); playing the rest.`;
}

/* ---------- Editor ---------- */

const editor = createEditor($("editor-host"), {
  onChange: edited,
  onRun: () => void start(),
  onStop: () => halt(),
  onHistory: showHistory,
  onPaste: (before) =>
    (pasted = { text: editor.text(), before, needed: lastNeeds }),
});
/** The opt-in packs the latest compiled code needed (`needsOptIn`). */
let lastNeeds: readonly GatedPack[] = [];
/**
 * The code right after a paste, until its compile shows which opt-in packs it needs, with
 * the code before the paste and the packs that code needed.
 */
let pasted:
  { text: string; before: string; needed: readonly GatedPack[] } | undefined;
/**
 * The opt-in packs that the paste which produced `text` newly requires: `needs` minus
 * what the code needed before. Empty for any other text; forgets the paste once its
 * compile arrived or the code moved on.
 */
function pasteNeeds(text: string, needs: readonly GatedPack[]): GatedPack[] {
  if (!pasted) return [];
  const hit = pasted.text === text;
  const added = hit ? needs.filter((p) => !pasted!.needed.includes(p)) : [];
  if (hit || pasted.text !== editor.text()) pasted = undefined;
  return added;
}
/**
 * Pasted code that names Dirt-Samples or drum machines pack sounds gets the line that
 * loads the pack (src/ui/opt-in.ts), as one undoable edit, unless the code changed since.
 */
async function addOptIns(text: string, packs: readonly GatedPack[]) {
  const { optInEdits } = await import("../src/ui/opt-in.ts");
  if (editor.text() !== text) return;
  const edits = optInEdits(text, packs);
  if (!edits.length) return;
  editor.apply(edits, { reveal: false, userEvent: "input.optin" });
  const names = packs.map((p) => OPT_IN[p].title).join(" and ");
  status(
    `Added the line that loads ${names} for the pasted code. Those sounds are fetched at runtime and have no verified licence: do not ship them.`,
  );
}
function showHistory() {
  const { undo, redo } = editor.history();
  $<HTMLButtonElement>("undo").disabled = !undo;
  $<HTMLButtonElement>("redo").disabled = !redo;
}
function edited() {
  const example = exampleById(currentExample);
  const text = editor.text();
  const dirty = !!example && text !== example.source;
  dirty ? drafts.set(currentExample, text) : drafts.delete(currentExample);
  saveSession();
  setDirty(dirty);
  if (!loading)
    status(
      playing
        ? "Edited. If it compiles, it takes over at an upcoming bar."
        : "Edited. Press Play to hear it.",
      playing ? "playing" : "idle",
    );
  setCompileState("pending");
  // No debounce: the view follows every keystroke that compiles (see preview()).
  void preview();
}
function setDirty(dirty: boolean) {
  $("dirty").hidden = !dirty;
  $("revert").hidden = !dirty;
}
function setCompileState(
  state: "idle" | "pending" | "ok" | "error" | "queued" | "live",
  error?: string,
  bar?: number,
) {
  const el = $("compile-state");
  el.dataset.state = state;
  el.textContent =
    state === "pending"
      ? "checking…"
      : state === "ok"
        ? "compiles"
        : state === "queued"
          ? `next: bar ${bar}`
          : state === "live"
            ? `live from bar ${bar}`
            : state === "error"
              ? playing
                ? "error · still playing last"
                : "error"
              : "";
  const strip = $("editor-error");
  strip.hidden = state !== "error";
  if (error) strip.textContent = error;
}

/* ---------- Compilation (a fresh, pre-started worker per compile) ---------- */

interface Compiled {
  compiled: CompiledScore;
  view: SongView;
  /** The document the score was compiled from; release it once its spans are installed. */
  snapshot: SourceSnapshot;
}
const cancels: Partial<Record<"main" | "preview" | "export", () => void>> = {};
const startCompiler = () => new SandboxedCompiler();
// Scripts may change globals, so each compile gets its own sandboxed worker. The next one is
// started while the editor is idle, taking worker startup off the keystroke-to-view path.
let spareCompiler: SandboxedCompiler | undefined;
function compilerWorker() {
  const worker = spareCompiler ?? startCompiler();
  spareCompiler = undefined;
  setTimeout(() => (spareCompiler ??= startCompiler()));
  return worker;
}
function compileSource(slot: "main" | "preview" | "export" = "main") {
  cancels[slot]?.();
  const snapshot = editor.snapshot();
  const source = snapshot.text;
  const worker = compilerWorker();
  return new Promise<Compiled>((resolve, reject) => {
    const done = () => {
      clearTimeout(timeout);
      worker.terminate();
      if (cancels[slot] === cancel) delete cancels[slot];
    };
    const fail = (error: Error) => {
      editor.release(snapshot);
      reject(error);
    };
    const timeout = setTimeout(() => {
      done();
      fail(
        new Error(
          "Composition took too long to compile. Check for an infinite loop.",
        ),
      );
    }, 4000);
    const cancel = () => {
      done();
      fail(new DOMException("Compilation canceled.", "AbortError"));
    };
    cancels[slot] = cancel;
    worker.onmessage = ({ data }) => {
      done();
      // Replies come from composition code, so they are checked like any untrusted input.
      const reply = data as { error?: unknown };
      if (reply?.error !== undefined)
        return fail(new Error(String(reply.error).slice(0, 500)));
      let compiled: CompiledScore;
      try {
        compiled = checkCompiled(reply, source.length);
      } catch (error) {
        return fail(error as Error);
      }
      // The song names gm_*, VCSL, Dirt or drum-machine sounds: fetch those indexes once
      // and compile again with them.
      const needs =
        compiled.needs?.filter((name) => !samplePacks()[name]) ?? [];
      const maps = missingSampleMaps(compiled.needsMaps);
      if (!needs.length && !maps.length)
        return resolve({ compiled, view: songView(compiled.score), snapshot });
      // A newer compile in this slot cancels the wait like it cancels a compile.
      const wait = () => {
        delete cancels[slot];
        editor.release(snapshot);
        reject(new DOMException("Compilation canceled.", "AbortError"));
      };
      cancels[slot] = wait;
      const settle = (again: boolean) => {
        if (cancels[slot] !== wait) return;
        delete cancels[slot];
        if (!again)
          return resolve({
            compiled,
            view: songView(compiled.score),
            snapshot,
          });
        editor.release(snapshot);
        resolve(compileSource(slot));
      };
      // Sample maps by address are fetched once the code has rested for a second, so
      // typing an address fetches nothing per keystroke; a newer compile takes over.
      const rested = new Promise((done) =>
        setTimeout(done, maps.length ? 1000 : 0),
      );
      const fetchMaps = rested.then(() =>
        cancels[slot] === wait && editor.text() === source
          ? loadSampleMaps(maps)
          : undefined,
      );
      // Offline, the song plays without them (their sounds as sines, with a warning).
      Promise.all([loadSamplePacks(needs), fetchMaps]).then(
        () => settle(true),
        () => settle(false),
      );
    };
    worker.onerror = (e) => {
      done();
      fail(new Error(e.message || "The compiler worker failed to start."));
    };
    worker.postMessage({
      source,
      packs: samplePacks(),
      maps: sampleMaps(),
    });
  });
}
const aborted = (error: unknown) =>
  error instanceof DOMException && error.name === "AbortError";
/** Waveforms follow the score once its samples are in; a newer compile supersedes it. */
let audioToken = 0;
function showAudio(value: Compiled) {
  const token = ++audioToken;
  void withSamples(value.compiled).then((prepared) => {
    if (token === audioToken && score === value.view)
      arrangement.setAudio(prepared);
  });
}
// At most one preview compile runs; keystrokes during it coalesce into one follow-up.
let previewing = false,
  previewAgain = false,
  errorTimer: ReturnType<typeof setTimeout> | undefined;
async function preview() {
  if (previewing) {
    previewAgain = true;
    return;
  }
  previewing = true;
  const token = generation,
    text = editor.text();
  try {
    const value = await compileSource("preview");
    const needs = value.compiled.needsOptIn ?? [];
    // The code before a paste may finish compiling only after the paste.
    if (pasted && value.snapshot.text === pasted.before) pasted.needed = needs;
    lastNeeds = needs;
    if (token !== generation || value.snapshot.text !== editor.text()) {
      editor.release(value.snapshot);
      return;
    }
    // The added line starts another compile, which plays the pack's sounds.
    const added = pasteNeeds(value.snapshot.text, needs);
    if (added.length) void addOptIns(value.snapshot.text, added);
    clearTimeout(errorTimer);
    // Code, score and track view stay in step; only audio waits for the next bar.
    if (!loading) {
      showScore(value, !playing);
      showAudio(value);
    }
    if (playing) return liveUpdate(value);
    editor.release(value.snapshot);
    setCompileState("ok");
    if (!loading && value.compiled.warnings.length)
      status(`Compiles.${warningText(value.compiled.warnings)}`);
  } catch (error) {
    // A newer draft is already queued; only the current text may report an error.
    if (aborted(error) || token !== generation || text !== editor.text())
      return;
    pasteNeeds(text, []);
    arrangement.clearPending();
    // Half-typed code is usually invalid for a moment; report it only once typing pauses.
    clearTimeout(errorTimer);
    errorTimer = setTimeout(() => {
      if (text !== editor.text()) return;
      setCompileState("error", message(error));
      if (playing)
        status(
          "The edit does not compile yet; the last working version keeps playing.",
          "playing",
        );
    }, 350);
  } finally {
    previewing = false;
    if (previewAgain) {
      previewAgain = false;
      void preview();
    }
  }
}

/* ---------- Live updates and playback highlighting ---------- */

interface Version extends Compiled {
  version: number;
  /** Bar of the loop at which this version took over. */
  bar: number;
  snapshot: SourceSnapshot;
  /** Set once the snapshot was released (its spans are installed or dropped). */
  released?: boolean;
}
/** What is sounding, and replacements the player accepted but has not switched to yet. */
let sounding: Version | undefined;
const queued = new Map<number, Version>();
let swapToken = 0;
function forget(
  entry: { snapshot: SourceSnapshot; released?: boolean } | undefined,
) {
  if (!entry || entry.released) return;
  editor.release(entry.snapshot);
  entry.released = true;
}
function clearLive() {
  swapToken++;
  fills.clear();
  for (const entry of queued.values()) forget(entry);
  queued.clear();
  forget(sounding);
  sounding = undefined;
  highlight.reset(undefined);
  editor.setSourceMap(null);
}
// Each live replacement builds an engine on the audio thread, so send at most one per 150 ms
// and only the newest; it still takes over at the same bar line.
let liveValue: Compiled | undefined,
  liveTimer: ReturnType<typeof setTimeout> | undefined,
  liveBusy = false,
  lastLive = -Infinity;
function liveUpdate(value: Compiled) {
  if (liveValue && liveValue !== value) editor.release(liveValue.snapshot);
  liveValue = value;
  setCompileState("pending");
  if (liveBusy || liveTimer) return;
  liveTimer = setTimeout(
    sendLive,
    Math.max(0, lastLive + 150 - performance.now()),
  );
}
async function sendLive() {
  liveTimer = undefined;
  const value = liveValue;
  liveValue = undefined;
  if (!value) return;
  liveBusy = true;
  lastLive = performance.now();
  try {
    await hotSwap(value);
  } finally {
    liveBusy = false;
    if (liveValue) liveUpdate(liveValue);
  }
}
function clearLiveUpdates() {
  clearTimeout(liveTimer);
  liveTimer = undefined;
  if (liveValue) editor.release(liveValue.snapshot);
  liveValue = undefined;
}
async function hotSwap(value: Compiled) {
  const target = player,
    token = generation,
    id = ++swapToken,
    source = value.snapshot.text;
  setCompileState("pending");
  const entry: Version = { ...value, version: -1, bar: 0 };
  try {
    const prepared = await withSamples(value.compiled, (text) => {
      if (id === swapToken) status(text, "playing");
    });
    if (token !== generation || target !== player || id !== swapToken)
      return forget(entry);
    const update: LiveUpdate = await target!.update(prepared);
    if (token !== generation || target !== player) return forget(entry);
    entry.version = update.version;
    entry.bar = update.bar;
    queued.set(update.version, entry);
    if (id !== swapToken || source !== editor.text()) return;
    setCompileState("queued", undefined, update.bar + 1);
    status(
      `Change compiled. It takes over at bar ${update.bar + 1}.${missingText(prepared)}${warningText(value.compiled.warnings)}`,
      "playing",
    );
  } catch (error) {
    forget(entry);
    if (
      aborted(error) ||
      token !== generation ||
      id !== swapToken ||
      source !== editor.text()
    )
      return;
    setCompileState("error", message(error));
    arrangement.clearPending();
    status(`Could not apply the change: ${message(error)}`, "playing");
  }
}
/** Versions sent only to add samples that arrived after playback started. */
const fills = new Set<number>();
/**
 * Once every sample of the playing song has arrived, hands the complete song to the player;
 * it takes over at the next bar. A live edit sent meanwhile already carries them all.
 */
async function fillIn(
  value: Compiled,
  token: number,
  swap: number,
  all: Promise<Prepared>,
) {
  const prepared = await all;
  const target = player;
  if (token !== generation || swap !== swapToken || !target) return;
  const update = await target.update(prepared);
  if (token !== generation || target !== player) return;
  fills.add(update.version);
  if (score === value.view) arrangement.setAudio(prepared);
  if (swap === swapToken)
    status(
      `Playing. Every sound is in from bar ${update.bar + 1}.${missingText(prepared)}${warningText(value.compiled.warnings)}`,
      "playing",
    );
}
/** Switch views and the highlighted spans when the player reports a new sounding version. */
function followVersion() {
  const version = player?.version() ?? 0;
  if (!sounding || version === sounding.version) return;
  if (fills.delete(version) && !queued.has(version)) {
    // The same code with all of its samples: views and spans stay as they are.
    sounding = { ...sounding, version };
    return;
  }
  const entry = queued.get(version);
  for (const [key, old] of queued)
    if (key <= version) {
      if (key !== version) forget(old);
      queued.delete(key);
    }
  forget(sounding);
  if (entry) {
    sounding = entry;
    // The timeline already shows the edited code; the transport follows what sounds.
    tape.setScore(entry.view);
    visualizer.setScore(entry.view);
    arrangement.setIntensity(intensity);
    if (!queued.size && entry.snapshot.text === editor.text()) {
      setCompileState("live", undefined, entry.bar + 1);
      // A seek while paused switches to the change without playing it yet.
      if (!paused)
        status(`Playing your change from bar ${entry.bar + 1}.`, "playing");
    }
    editor.setSourceMap(entry.snapshot, entry.compiled.spans);
    forget(entry);
  } else {
    // An unknown version (superseded on its way to the player) must not reuse old spans.
    sounding = { ...sounding, version, released: true };
    editor.setSourceMap(null);
  }
  highlight.reset(entry);
}
/** How long a released span takes to go dark. Snapping off at the rate of sixteenth
    notes strobes the editor; a slow fade keeps bright blocks from flickering. */
const FADE_MS = 300;
/** Fade levels are rounded to this many steps, so the editor redraws at most this often per span. */
const FADE_STEPS = 24;
/** Lights the source spans of the events sounding at the playback position. */
class Highlighter {
  /** Spans lit on the last update, and spans released since then that are still fading. */
  private shown = new Map<number, string>();
  private fading = new Map<number, { color: string; at: number }>();
  private entry: Version | undefined;
  private reach = 0.09;
  /** Events whose sound continues past the end of the loop, into the next pass. */
  private wrapping: number[] = [];
  private from = 0;
  private held = false;
  private loop = 0;
  private key = "";
  reset(entry: Version | undefined) {
    this.entry = entry?.compiled.spans.length ? entry : undefined;
    // A version starts notes from its hand-over or the last jump. After a hand-over,
    // earlier held notes belong to the retired version; after a jump they are picked up.
    this.from = player?.since() ?? 0;
    this.held = player?.pickedUp() ?? false;
    this.loop = player?.loops() ?? 0;
    this.wrapping = [];
    this.reach = 0.09;
    if (this.entry) {
      const { score } = this.entry.compiled;
      score.events.forEach((e, i) => {
        this.reach = Math.max(this.reach, Math.min(e.d, score.seconds));
        if (e.t + e.d > score.seconds) this.wrapping.push(i);
      });
    }
    this.shown.clear();
    this.fading.clear();
    if (this.key) editor.setSounding([]);
    this.key = "";
  }
  update(position: number, loop: number) {
    const entry = this.entry;
    if (!entry || editor.view.composing) return;
    if (loop !== this.loop) {
      // A new pass: every event plays, and the last pass's long notes ring into it.
      this.loop = loop;
      this.from = 0;
      this.held = true;
    }
    const { score, events: spansOf } = entry.compiled;
    const events = score.events;
    const lit = new Map<number, string>();
    const light = (i: number) => {
      const event = events[i]!;
      const track = entry.view.tracks[event.track];
      // Layers faded out by intensity or silenced by mute/solo are not sounding.
      if (
        !track ||
        intensityGain(track.intensity, intensity) < 0.05 ||
        arrangement.isSilenced(track.name)
      )
        return;
      for (const span of spansOf[i] ?? [])
        if (!lit.has(span)) lit.set(span, colors[event.track % colors.length]!);
    };
    let lo = 0,
      hi = events.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      events[mid]!.t < position - this.reach ? (lo = mid + 1) : (hi = mid);
    }
    for (let i = lo; i < events.length && events[i]!.t <= position; i++) {
      const e = events[i]!;
      if (e.t < this.from - 1e-6 && !(this.held && e.t + e.d > this.from))
        continue;
      // Short drum hits stay lit long enough to see; held notes for their duration.
      if (position < e.t + Math.max(e.d, 0.09)) light(i);
    }
    if (this.held || loop > 0)
      for (const i of this.wrapping) {
        const e = events[i]!;
        if (position < e.t + e.d - score.seconds) light(i);
      }
    const now = performance.now();
    for (const [span, color] of this.shown)
      if (!lit.has(span)) this.fading.set(span, { color, at: now });
    this.shown = lit;
    const spans = [...lit].map(([span, color]) => ({ span, color, level: 1 }));
    for (const [span, { color, at }] of this.fading) {
      const t = (now - at) / FADE_MS;
      // Smoothstep: no sudden drop as a note ends, and no pop as the glow disappears.
      const level =
        Math.round((1 - t * t * (3 - 2 * t)) * FADE_STEPS) / FADE_STEPS;
      if (lit.has(span) || t >= 1 || level <= 0) this.fading.delete(span);
      else spans.push({ span, color, level });
    }
    const key = spans.map((s) => `${s.span}${s.color}${s.level}`).join(",");
    if (key === this.key) return;
    this.key = key;
    editor.setSounding(spans);
  }
}
const highlight = new Highlighter();

/* ---------- Views ---------- */

// Depth of field toward the back of the field; list edges soften under scroll.
edgeBlur($("viz"), "top", { size: "42%", max: 6, fade: 0.2 });
scrollBlur(document.querySelector<HTMLElement>(".library")!, {
  size: "56px",
  max: 8,
  fade: 0.6,
});
const visualizer = new Visualizer($("viz-live"), $("viz-static"), {
  analyser: () => player?.getAnalyser(),
  position: () => player?.position() ?? 0,
});
// Notation hovers follow the playing score's clock.
setPlayback(() =>
  playing && score && player
    ? { seconds: player.position(), bpm: score.bpm }
    : null,
);
const arrangement = new Arrangement(
  $("roll"),
  $("track-labels"),
  $("playhead"),
  $("waveform-status"),
);
/** Timeline edits become ordinary, undoable code edits that compile like typing. */
function editFromArrangement(what: string, changes: () => SourceChange[]) {
  try {
    const text = editor.text();
    const edits = changes().filter(
      (c) => text.slice(c.from, c.to) !== c.insert,
    );
    if (!edits.length) return true;
    editor.apply(edits);
  } catch (error) {
    status(message(error), playing ? "playing" : "error");
    return false;
  }
  status(
    playing
      ? `${what} written to the code. It takes over at the next bar.`
      : `${what} written to the code.`,
    playing ? "playing" : "idle",
  );
  return true;
}
// A gain slider is heard as it moves; the code it writes takes over at the next bar.
arrangement.onLevel = (track, level) => player?.setTrackLevel(track, level);
arrangement.onMix = (silenced, summary) => {
  player?.setMutedTracks(silenced);
  if (summary) status(summary, playing ? "playing" : "idle");
};
arrangement.editing = {
  windows(track) {
    try {
      return trackWindows(editor.text(), track);
    } catch (error) {
      status(message(error), playing ? "playing" : "error");
    }
  },
  setWindows: (track, windows) =>
    editFromArrangement(`Bars of ${track}`, () =>
      setTrackWindows(editor.text(), track, windows),
    ),
  setGain: (track, gain, current) =>
    editFromArrangement(`Gain of ${track}`, () =>
      setTrackGain(editor.text(), track, gain, current),
    ),
  locked: (track) => trackEditable(editor.text(), track),
};
const tape = new TapeTransport(
  { left: $("reel-left"), right: $("reel-right"), ticks: $("beat-ticks") },
  { bar: $("bar-beat"), frac: $("position-frac") },
);
const slider = new IntensitySlider(intensityInput, $("intensity-marks"));
let lastMeter = 0;
visualizer.onLevel = (peak) => {
  const now = performance.now();
  if (now - lastMeter < 100 && peak > 0) return;
  lastMeter = now;
  const db = peak > 0.00001 ? 20 * Math.log10(peak) : -Infinity;
  $("viz-db").textContent = Number.isFinite(db)
    ? `${db.toFixed(1)} dB`
    : "−∞ dB";
  $("viz-meter-fill").style.setProperty(
    "--level",
    String(Math.max(0, Math.min(1, (db + 60) / 60))),
  );
};

/** `transport` also retimes the tape and visualizer; while playing they follow the audio. */
function showScore(compiled: Compiled, transport = true) {
  const value = compiled.view;
  score = value;
  $("title").textContent =
    value.title || exampleById(currentExample)?.title || "Untitled";
  $("tempo").textContent = String(value.bpm);
  $("bars").textContent = String(Math.round(value.bars * 1000) / 1000);
  $("tracks").textContent = String(value.tracks.length);
  $("duration").textContent = time(value.seconds);
  $("note-count").textContent =
    `${value.events.length} notes · ${value.tracks.length} layers${value.loop ? " · loops" : ""}`;
  slider.setThresholds(
    value.tracks
      .map((track, i) => ({
        value: track.intensity,
        color: colors[i % colors.length]!,
        name: track.name,
      }))
      .filter((mark) => mark.value > 0),
  );
  arrangement.setScore(value, colors);
  editor.setTrackColors(
    Object.fromEntries(
      value.tracks.map((t, i) => [t.name, colors[i % colors.length]!]),
    ),
  );
  if (transport) {
    visualizer.setScore(value);
    tape.setScore(value);
  }
  if (!playing && !loading) showCue();
}

/* ---------- Transport ---------- */

function setPlayButton(state: "idle" | "loading" | "playing" | "paused") {
  play.dataset.state = state;
  play.disabled = state === "loading";
  play.setAttribute("aria-busy", String(state === "loading"));
  play.querySelector(".play-label")!.textContent =
    state === "loading"
      ? "Loading…"
      : state === "playing"
        ? "Pause"
        : state === "paused"
          ? "Resume"
          : "Play";
  play.setAttribute(
    "aria-label",
    state === "playing"
      ? "Pause playback"
      : state === "paused"
        ? "Resume playback"
        : "Play composition",
  );
}
function showLoop(loop: number | undefined) {
  const text = loop === undefined ? "–" : String(loop + 1);
  if (text !== lastLoop) {
    const el = $("loop-count");
    el.textContent = lastLoop = text;
    el.parentElement!.dataset.empty = String(loop === undefined);
  }
}
/** While stopped, park the playhead where Play will start. */
function showCue() {
  if (!score || cue >= score.seconds + score.tail) cue = 0;
  $("position").textContent = lastClock = time(cue);
  showLoop(undefined);
  arrangement.setPosition(cue || undefined, false);
  tape.setPosition(cue || undefined);
}
function stop() {
  generation++;
  playing = false;
  paused = false;
  loading = false;
  cue = 0;
  cancels.main?.();
  cancels.preview?.();
  previewAgain = false;
  clearTimeout(errorTimer);
  clearLiveUpdates();
  setCompileState("idle");
  clearLive();
  player?.dispose();
  player = undefined;
  if (audioContext && audioContext.state !== "closed")
    void audioContext.close();
  audioContext = undefined;
  setPlayButton("idle");
  showCue();
  visualizer.setActive(false);
  document.body.classList.remove("is-playing");
}
function halt() {
  if (!playing && !loading) return;
  stop();
  status("Stopped.");
}
async function pause() {
  const target = player;
  if (!playing || paused || !target) return;
  paused = true;
  setPlayButton("paused");
  // Said now, not once the fade has finished: an edit may report its own status meanwhile.
  status(`Paused at ${time(target.position())}.`);
  try {
    await target.pause();
  } catch (error) {
    if (target === player) status(message(error), "error");
  }
}
async function resume() {
  const target = player;
  if (!playing || !paused || !target) return;
  paused = false;
  setPlayButton("playing");
  try {
    await target.resume();
    if (target === player && !paused) status("Playing.", "playing");
  } catch (error) {
    if (target === player) status(message(error), "error");
  }
}
/** The transport's main key: play when stopped, otherwise pause or resume. */
function playPause() {
  if (loading) return;
  if (!playing) void start();
  else if (paused) void resume();
  else void pause();
}
/** Move the playhead: a jump while playing or paused, the starting point while stopped. */
function seekTo(seconds: number) {
  if (!score || loading) return;
  const end = score.seconds + score.tail;
  const position = Math.max(0, Math.min(seconds, end - 0.05));
  if (!playing || !player) {
    cue = position;
    showCue();
    status(
      cue
        ? `Play starts at ${time(cue)}.`
        : `Ready. Press play or ${mod}+Enter to hear the composition.`,
    );
    return;
  }
  const target = player;
  const follow = () => {
    if (target !== player) return;
    highlight.reset(sounding);
    if (paused) status(`Paused at ${time(target.position())}.`);
  };
  target.seek(position).then(follow, (error) => {
    if (target === player && !aborted(error))
      status(message(error), paused ? "idle" : "playing");
  });
  follow();
}
async function start() {
  // Restarting goes back to the beginning; from a stop, Play starts at the parked playhead.
  const from = playing || loading ? 0 : cue;
  stop();
  const token = generation;
  loading = true;
  setPlayButton("loading");
  status("Compiling composition…", "busy");
  let compiled = false;
  try {
    // Resume directly in the click/keyboard gesture, before compilation or network awaits.
    const context = new AudioContext({ latencyHint: "interactive" });
    audioContext = context;
    const resumed = context.resume();
    void resumed.catch(() => {});
    const value = await compileSource("main");
    if (token !== generation) return editor.release(value.snapshot);
    compiled = true;
    setCompileState("ok");
    showScore(value);
    sounding = { ...value, version: 0, bar: 0 };
    status("Loading instruments…", "busy");
    // Start without waiting for every sample: once the sounds of the first
    // seconds are in, play; the rest join at the next bar as they arrive.
    const { order, soon } = firstUse(value.compiled, from, 4);
    const all = withSamples(
      value.compiled,
      (text) => {
        if (token === generation && loading) status(text, "busy");
      },
      order,
    );
    const early = loader
      .load(value.compiled.sources, soon)
      .then(() =>
        prepareScore(value.compiled, loader.available(value.compiled.sources)),
      );
    const swap = swapToken;
    const race = await Promise.race([
      all.then((p) => ({ prepared: p, complete: true })),
      early.then((p) => ({ prepared: p, complete: false })),
    ]);
    const { prepared } = race;
    // Sounds still on their way (failed ones are reported, not waited for).
    const pending = Object.values(prepared.failed).filter(
      (reason) => reason === "not loaded",
    ).length;
    const complete = race.complete || pending === 0;
    if (token !== generation) return;
    if (score === value.view) arrangement.setAudio(prepared);
    const next = new WasmPlayer(context);
    player = next;
    await next.load(prepared);
    if (token !== generation) {
      next.dispose();
      return;
    }
    await resumed;
    next.setControl("intensity", intensity);
    next.setMutedTracks(arrangement.silencedTracks());
    await next.play(from < value.view.seconds + value.view.tail ? from : 0);
    if (token !== generation) {
      next.dispose();
      return;
    }
    playing = true;
    loading = false;
    setPlayButton("playing");
    document.body.classList.add("is-playing");
    visualizer.setActive(true);
    status(
      complete
        ? `Playing.${missingText(prepared)}${warningText(value.compiled.warnings)}`
        : `Playing. ${plural(pending, "more sound")} loading; they join at a bar line once in.`,
      "playing",
    );
    if (!complete) void fillIn(value, token, swap, all);
    editor.setSourceMap(sounding.snapshot, value.compiled.spans);
    forget(sounding);
    highlight.reset(sounding);
    animate();
    // Edits typed while instruments were loading apply live as well.
    if (editor.text() !== value.snapshot.text) void preview();
  } catch (error) {
    if (token !== generation) return;
    stop();
    if (!compiled) setCompileState("error", message(error));
    status(message(error), "error");
  }
}
let frame = 0;
function animate() {
  cancelAnimationFrame(frame);
  frame = 0;
  if (!playing || !score || !player) return;
  followVersion();
  const position = player.position(),
    loop = player.loops();
  highlight.update(position, loop);
  const clock = time(position);
  if (clock !== lastClock) $("position").textContent = lastClock = clock;
  showLoop(score.loop ? loop : undefined);
  arrangement.setPosition(position);
  tape.setPosition(position);
  if (player.ended()) {
    stop();
    status("Finished. Press Play to hear it again.");
    return;
  }
  frame = requestAnimationFrame(animate);
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && playing) animate();
});

/* ---------- Examples ---------- */

async function choose(id: string) {
  const example = exampleById(id);
  if (!example) return;
  stop();
  arrangement.resetMix();
  const token = generation;
  currentExample = id;
  saveSession();
  editor.setText(drafts.get(id) ?? example.source);
  setDirty(drafts.has(id));
  $("filename").textContent = `${id}.music.js`;
  $("library-title").textContent = example.title;
  document
    .querySelectorAll<HTMLButtonElement>("[data-example]")
    .forEach((button) => {
      const selected = button.dataset.example === id;
      button.classList.toggle("selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
  document
    .querySelectorAll(".song")
    .forEach((row) =>
      row.classList.toggle("selected", !!row.querySelector(".selected")),
    );
  status("Compiling…", "busy");
  try {
    const value = await compileSource();
    editor.release(value.snapshot);
    if (token !== generation) return;
    setCompileState("ok");
    showScore(value);
    showAudio(value);
    status(
      `Ready. Press play or ${mod}+Enter to hear the composition.${warningText(value.compiled.warnings)}`,
    );
  } catch (error) {
    if (token !== generation) return;
    setCompileState("error", message(error));
    status(message(error), "error");
  }
}
/* ---------- Compositions: a modal opened from the top bar ---------- */

const library = $<HTMLDialogElement>("library");
function openLibrary() {
  if (library.open) return;
  library.showModal();
  library.querySelector<HTMLButtonElement>(".version.selected")?.focus();
}
$("open-library").onclick = openLibrary;
$("close-library").onclick = () => library.close();
// A click on the backdrop (the dialog element itself, outside its content) closes it.
library.addEventListener("click", (e) => {
  if (e.target === library) library.close();
});
library.addEventListener("close", () => $("open-library").focus());

const credits = $<HTMLDialogElement>("credits");
$("open-credits").onclick = () => credits.showModal();
$("close-credits").onclick = () => credits.close();
credits.addEventListener("click", (e) => {
  if (e.target === credits) credits.close();
});
/** The song's name opens one of its versions at random, another one than is open. */
function chooseSong(id: string) {
  const versions = songs.find((s) => s.id === id)?.versions ?? [];
  const others = versions.filter((e) => e.id !== currentExample);
  const pool = others.length ? others : versions;
  const pick = pool[Math.floor(Math.random() * pool.length)];
  if (pick) void choose(pick.id);
}
/** Arrow keys move through the songs and versions: left and right in reading
 * order, up and down to the same column in the song above or below. */
const versionGrid = [...document.querySelectorAll(".song")].map((row) => [
  ...row.querySelectorAll<HTMLButtonElement>("[data-song], [data-example]"),
]);
const libraryButtons = versionGrid.flat();
libraryButtons.forEach((button, i) => {
  button.onclick = () => {
    library.close();
    if (button.dataset.song) chooseSong(button.dataset.song);
    else void choose(button.dataset.example!);
  };
  button.onkeydown = (e) => {
    const across = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    const down = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!across && !down) return;
    e.preventDefault();
    if (across) {
      const n = libraryButtons.length;
      libraryButtons[(i + across + n) % n]!.focus();
      return;
    }
    const row = versionGrid.findIndex((r) => r.includes(button));
    const column = versionGrid[row]!.indexOf(button);
    const next =
      versionGrid[(row + down + versionGrid.length) % versionGrid.length]!;
    next[Math.min(column, next.length - 1)]!.focus();
  };
});
$("undo").onclick = () => editor.undo();
$("redo").onclick = () => editor.redo();
$("revert").onclick = () => {
  drafts.delete(currentExample);
  void choose(currentExample);
  editor.focus();
};

/* ---------- Controls ---------- */

play.onclick = playPause;
arrangement.onSeek = seekTo;
$("stop").onclick = () => {
  stop();
  status("Stopped.");
};
intensityInput.oninput = () => {
  intensity = Number(intensityInput.value) / 100;
  $("intensity-value").firstChild!.textContent = String(
    Math.round(intensity * 100),
  );
  slider.setValue(intensity);
  player?.setControl("intensity", intensity);
  arrangement.setIntensity(intensity);
  saveSession();
};
/** The code collapses to a rail beside the timeline, like a sidebar. */
const codeKey = "walzer:code-collapsed";
function setCodeCollapsed(collapsed: boolean) {
  studio.classList.toggle("code-collapsed", collapsed);
  const toggle = $("code-toggle"),
    label = collapsed ? "Show code" : "Hide code";
  toggle.setAttribute("aria-expanded", String(!collapsed));
  toggle.setAttribute("aria-label", label);
  toggle.title = `${label} (E)`;
  try {
    localStorage.setItem(codeKey, collapsed ? "1" : "0");
  } catch {}
}
const toggleCode = () => {
  const collapsing = !studio.classList.contains("code-collapsed");
  // Focus would otherwise be left in the hidden editor.
  if (collapsing && $("editor-host").contains(document.activeElement))
    $("code-toggle").focus();
  setCodeCollapsed(collapsing);
};
$("code-toggle").onclick = toggleCode;
try {
  if (localStorage.getItem(codeKey) === "1") setCodeCollapsed(true);
} catch {}

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName));
/** Text fields keep their own undo; sliders and buttons have none. The code editor's own
 * keymap handles its keys first, so what reaches here from it (Ctrl+Shift+Z) is ours. */
const textField = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  !target.closest(".cm-content") &&
  (target.isContentEditable ||
    target.tagName === "TEXTAREA" ||
    (target instanceof HTMLInputElement &&
      !/^(range|checkbox|radio|button|submit|reset|color|file)$/.test(
        target.type,
      )));
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented) return;
  const modKey = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  // The code's undo history works from anywhere, e.g. right after a timeline edit.
  if (
    modKey &&
    !e.altKey &&
    (key === "z" || key === "y") &&
    !textField(e.target)
  ) {
    e.preventDefault();
    if (key === "z" && !e.shiftKey) editor.undo();
    else editor.redo();
  } else if (modKey && e.key === "Enter") {
    e.preventDefault();
    void start();
  } else if (modKey && e.key === ".") {
    e.preventDefault();
    halt();
  } else if (modKey || e.altKey || typing(e.target)) return;
  else if (e.key === " " && e.target === document.body) {
    e.preventDefault();
    loading ? halt() : playPause();
  } else if (
    score &&
    !library.open &&
    (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Home")
  ) {
    e.preventDefault();
    // Step to the bar line before or after the playhead; the loop wraps.
    const bar = score.seconds / score.bars,
      length = score.seconds + score.tail,
      at = playing ? (player?.position() ?? 0) : cue;
    const next =
      e.key === "Home"
        ? 0
        : e.key === "ArrowLeft"
          ? Math.max(0, Math.ceil(at / bar - 0.05) - 1) * bar
          : (Math.floor(at / bar + 0.05) + 1) * bar;
    seekTo(score.loop && next >= length - 1e-6 ? 0 : next);
  } else if ((e.key === "o" || e.key === "O") && !library.open) {
    e.preventDefault();
    openLibrary();
  } else if ((e.key === "e" || e.key === "E") && !library.open) {
    e.preventDefault();
    toggleCode();
  } else if (e.key === "Escape") {
    document
      .querySelector<HTMLDetailsElement>(".shortcuts[open]")
      ?.removeAttribute("open");
  }
});

/* ---------- Export ---------- */

function download(bytes: BlobPart, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes], { type })),
    a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
async function busy(button: HTMLButtonElement, task: () => Promise<void>) {
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  try {
    await task();
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "AbortError"))
      status(message(error), "error");
  } finally {
    button.disabled = false;
    button.removeAttribute("aria-busy");
  }
}
async function exportCompile(): Promise<Prepared> {
  let value: Compiled;
  try {
    value = await compileSource("export");
    editor.release(value.snapshot);
    setCompileState("ok");
    if (!playing && !loading) showScore(value);
  } catch (error) {
    setCompileState("error", message(error));
    throw error;
  }
  return withSamples(value.compiled, (text) => status(text, "busy"));
}
$<HTMLButtonElement>("export-score").onclick = () =>
  void busy($("export-score"), async () => {
    status("Packing score and samples…", "busy");
    const prepared = await exportCompile();
    download(
      packedScore(prepared, 2),
      `${currentExample}.json`,
      "application/json",
    );
    status(
      `Score exported as JSON with its samples.${missingText(prepared)}${unverifiedText(prepared)}`,
    );
  });
$<HTMLButtonElement>("export-wav").onclick = () =>
  void busy($("export-wav"), async () => {
    status("Rendering WAV…", "busy");
    const prepared = await exportCompile();
    const tail = exportTail(prepared.score);
    if (prepared.score.seconds + tail > 240)
      throw new Error(
        "Browser export is limited to four minutes. Use the native renderer for longer pieces.",
      );
    status("Rendering WAV…", "busy");
    const module = await wasmModule();
    renderWorker?.terminate();
    const worker = new Worker(new URL("./render.worker.ts", import.meta.url), {
      type: "module",
    });
    renderWorker = worker;
    const json = new TextEncoder().encode(JSON.stringify(prepared.score));
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      const timeout = setTimeout(() => {
        worker.terminate();
        reject(new Error("Audio render timed out."));
      }, 180000);
      worker.onmessage = ({ data }) => {
        clearTimeout(timeout);
        worker.terminate();
        data.error ? reject(new Error(data.error)) : resolve(data.bytes);
      };
      worker.onerror = (e) => {
        clearTimeout(timeout);
        worker.terminate();
        reject(new Error(e.message || "The render worker failed."));
      };
      worker.postMessage(
        {
          score: json.buffer,
          samples: prepared.samples,
          module,
          intensity,
          tail,
        },
        [json.buffer],
      );
    });
    download(bytes, `${currentExample}.wav`, "audio/wav");
    status(
      `WAV ready: one loop plus its tail, stereo, 48 kHz.${missingText(prepared)}${unverifiedText(prepared)}`,
    );
  });

window.addEventListener("beforeunload", () => {
  arrangement.dispose();
  player?.dispose();
  for (const cancel of Object.values(cancels)) cancel?.();
  renderWorker?.terminate();
});
setPlayButton("idle");
intensityInput.value = String(Math.round(intensity * 100));
intensityInput.dispatchEvent(new Event("input"));
if (examples.length) void choose(currentExample);
else status("No examples found in examples/*.music.js.", "error");
