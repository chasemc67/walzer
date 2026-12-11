// Samples for a Score v2: fetched from where `CompileResult.sources` says, decoded to PCM,
// cached for the session, then written into the score's asset table (rate, length,
// channels) together with the values that needed the sample's length (`deferred`).
//
// Bundled files (FLAC) come from the app's `audio/` folder; everything else (VCSL, FluidR3
// soundfonts, Dirt-Samples, the drum machines pack, `samples()` maps and repositories) from
// its URL. WAV, FLAC and AIFF files are decoded here, so the result is exact and the same in
// Node and in the browser; other formats (MP3, OGG and the MP3s inside WebAudioFont files)
// need the `decode` callback, which the browser provides with `decodeAudioData` and the Node
// scripts with Walzer's own decoder (scripts/decode.ts).
//
// A sample that cannot be loaded does not stop the score: `prepareScore` drops the events
// that use it and the caller reports it.

import type { DeferredEvent } from "../score/compile.ts";
import type { AssetSource } from "../score/samples.ts";
import { isUnverifiedSource } from "../score/opt-in.ts";
import type { EventV2, ScoreV2 } from "../score/types.ts";
import { decodeFlac, isFlac } from "./flac.ts";

export interface SampleData {
  sampleRate: number;
  /** Left (or mono) channel. */
  data: Float32Array;
  right?: Float32Array;
}

/** Decodes a compressed audio file (MP3, OGG, …) into PCM. */
export type Decoder = (bytes: ArrayBuffer) => Promise<SampleData>;

export interface LoadProgress {
  /** Assets finished (loaded or failed) and asked for. */
  done: number;
  total: number;
  /** Bytes received so far over the network (bundled files included). */
  bytes: number;
  /** Assets that are not bundled with Walzer. */
  remote: number;
}

export interface LoadResult {
  samples: Record<string, SampleData>;
  /** Asset id → why it could not be loaded. */
  failed: Record<string, string>;
}

export interface AssetLoaderOptions {
  /** Prefix for bundled paths (`audio/…`), e.g. Vite's BASE_URL. Default "/". */
  base?: string;
  /**
   * Where the bundled samples are served, when not at `<base>audio/`: a folder URL such as
   * a CDN copy of Walzer's `public/audio/`.
   */
  audio?: string;
  /**
   * Cache Storage to keep files that cannot change (bundled files by their content hash,
   * packs pinned to a commit) across visits. Audio without a verified licence is never
   * kept. Off by default.
   */
  cache?: string;
  decode?: Decoder;
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /** Largest file accepted, in bytes (default 64 MiB). */
  maxBytes?: number;
  /** Reads bundled files without the network (Node scripts). */
  readBundled?: (path: string) => Promise<ArrayBuffer>;
  /** Skip assets that are not bundled (Node scripts without network). */
  bundledOnly?: boolean;
}

let decodeContext: OfflineAudioContext | undefined;
/** A Decoder for browsers: compressed formats through Web Audio's decodeAudioData. */
export const decodeWithWebAudio: Decoder = async (bytes) => {
  decodeContext ??= new OfflineAudioContext(2, 1, 48000);
  const buffer = await decodeContext.decodeAudioData(bytes);
  return {
    sampleRate: buffer.sampleRate,
    data: buffer.getChannelData(0),
    ...(buffer.numberOfChannels > 1 ? { right: buffer.getChannelData(1) } : {}),
  };
};

/** Engine limits (matched by native/src/v2/score.rs). */
export const MAX_ASSET_FRAMES = 1_440_000;
export const SAMPLE_BUDGET = 17_280_000;

type Manifest = { base: string; sounds: Record<string, unknown> };

/** A key that changes whenever the file behind an asset id changes. */
export function sourceKey(source: AssetSource): string {
  return [
    source.url ?? "",
    source.zone ?? "",
    (source.manifests ?? []).join(" "),
    source.name ?? "",
    source.n ?? "",
  ].join("|");
}

export class AssetLoader {
  private readonly base: string;
  private readonly decode?: Decoder;
  private readonly fetcher: NonNullable<AssetLoaderOptions["fetch"]>;
  private readonly maxBytes: number;
  private readonly options: AssetLoaderOptions;
  /** Decoded samples by source key: one fetch and decode per file and session. */
  private readonly samples = new Map<string, Promise<SampleData>>();
  /** Raw files by URL (a WebAudioFont file holds the zones of many assets). */
  private readonly files = new Map<string, Promise<ArrayBuffer>>();
  private readonly manifests = new Map<string, Promise<Manifest>>();
  /** Decoded samples that have arrived, by source key. */
  private readonly ready = new Map<string, SampleData>();
  /** Why a sample's last attempt failed, by source key, until it is tried again. */
  private readonly errors = new Map<string, string>();
  private bytes = 0;

  constructor(options: AssetLoaderOptions = {}) {
    this.options = options;
    this.base = options.base ?? "/";
    this.decode = options.decode;
    this.fetcher =
      options.fetch ?? ((url, init) => globalThis.fetch(url, init));
    this.maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
  }

  /** Loads the given assets (default: all of `sources`). Never rejects. */
  async load(
    sources: Record<string, AssetSource>,
    ids: Iterable<string> = Object.keys(sources),
    onProgress?: (progress: LoadProgress) => void,
  ): Promise<LoadResult> {
    const list = [...new Set(ids)].filter((id) => sources[id]);
    const samples: Record<string, SampleData> = {};
    const failed: Record<string, string> = {};
    const remote = list.filter((id) => !sources[id]!.bundled).length;
    let done = 0;
    const report = () =>
      onProgress?.({ done, total: list.length, bytes: this.bytes, remote });
    report();
    // A few files at a time: enough to hide latency, few enough to keep memory bounded.
    let next = 0;
    const worker = async () => {
      while (next < list.length) {
        const id = list[next++]!;
        try {
          samples[id] = await this.sample(sources[id]!, id);
        } catch (error) {
          failed[id] = error instanceof Error ? error.message : String(error);
        }
        done++;
        report();
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, list.length) }, worker));
    return { samples, failed };
  }

  /**
   * The given assets that have already arrived, and those that failed, without waiting for
   * the others (which `prepareScore` then reports as "not loaded").
   */
  available(
    sources: Record<string, AssetSource>,
    ids: Iterable<string> = Object.keys(sources),
  ): LoadResult {
    const samples: Record<string, SampleData> = {};
    const failed: Record<string, string> = {};
    for (const id of ids) {
      if (!sources[id]) continue;
      const key = sourceKey(sources[id]);
      const data = this.ready.get(key);
      if (data) samples[id] = data;
      else if (this.errors.has(key)) failed[id] = this.errors.get(key)!;
    }
    return { samples, failed };
  }

  /** One asset's PCM, cached by its source. `id` is the score's asset id, when known. */
  sample(source: AssetSource, id?: string): Promise<SampleData> {
    const key = sourceKey(source);
    let hit = this.samples.get(key);
    if (!hit) {
      hit = this.fetchSample(source, isUnverifiedSource(source, id));
      this.samples.set(key, hit);
      this.errors.delete(key);
      hit.then(
        (data) => this.ready.set(key, data),
        (error) =>
          this.errors.set(
            key,
            error instanceof Error ? error.message : String(error),
          ),
      );
      // A failure is not cached: a later play may succeed (network back, typo fixed).
      hit.catch(() => this.samples.delete(key));
    }
    return hit;
  }

  /** `unverified`: audio without a verified licence, never stored (see `file`). */
  private async fetchSample(
    source: AssetSource,
    unverified: boolean,
  ): Promise<SampleData> {
    if (this.options.bundledOnly && !source.bundled)
      throw new Error("not bundled (on-demand samples load in the browser)");
    if (source.manifests) return this.fromManifests(source, unverified);
    if (!source.url)
      throw new Error("no usable URL (use http(s) URLs in samples())");
    if (source.format === "webaudiofont") {
      const text = new TextDecoder().decode(
        await this.file(source, source.url, unverified),
      );
      const zones = webAudioFontZones(text);
      const zone = zones[source.zone ?? 0];
      if (!zone) throw new Error(`soundfont zone ${source.zone} missing`);
      return this.decodeBytes(base64Bytes(zone));
    }
    return this.decodeBytes(await this.file(source, source.url, unverified));
  }

  /** `samples('github:…')` and sample-map URLs: find the name in their sample map. */
  private async fromManifests(
    source: AssetSource,
    unverified: boolean,
  ): Promise<SampleData> {
    const name = source.name ?? "";
    // Maps that could not be loaded, with why ("x.test/map.json answered 404").
    const failed: string[] = [];
    for (const url of source.manifests ?? []) {
      let manifest: Manifest;
      try {
        manifest = await this.manifest(url);
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        failed.push(
          why.includes(shortUrl(url)) ? why : `${shortUrl(url)}: ${why}`,
        );
        continue;
      }
      const file = manifestFile(manifest, name, source.n ?? 0);
      if (file)
        return this.decodeBytes(
          await this.file({ ...source, bundled: false }, file, unverified),
        );
    }
    throw new Error(
      `"${name}" is in none of the loaded sample maps${failed.length ? `; not loaded: ${failed.join("; ")}` : ""}`,
    );
  }

  manifest(url: string): Promise<Manifest> {
    let hit = this.manifests.get(url);
    if (!hit) {
      hit = (async () => {
        const bytes = await this.download(url);
        const json = JSON.parse(new TextDecoder().decode(bytes)) as Record<
          string,
          unknown
        >;
        if (!json || typeof json !== "object" || Array.isArray(json))
          throw new Error("not a sample map");
        const base =
          typeof json._base === "string"
            ? json._base
            : url.slice(0, url.lastIndexOf("/") + 1);
        return { base, sounds: json };
      })();
      this.manifests.set(url, hit);
      hit.catch(() => this.manifests.delete(url));
    }
    return hit;
  }

  private file(
    source: AssetSource,
    url: string,
    unverified: boolean,
  ): Promise<ArrayBuffer> {
    let full = url;
    if (source.bundled) {
      full = this.options.audio
        ? this.options.audio.replace(/\/?$/, "/") + url.replace(/^audio\//, "")
        : this.base + url;
      if (source.hash) full += `?v=${source.hash}`;
    }
    let hit = this.files.get(full);
    if (!hit) {
      // Bundled files carry their content hash and packs a pinned commit: such a URL always
      // means the same bytes, so a stored copy can be used without asking the network.
      // Audio without a verified licence (the opt-in packs Dirt-Samples and
      // the drum machines pack, other samples() sources) is not written to the sample cache
      // and is requested with `no-store`, so the browser's HTTP cache does not keep it.
      const unknown = unverified || isUnverifiedSource({ url: full });
      const lasting =
        ((source.bundled && !!source.hash) || /\/[0-9a-f]{40}\//.test(full)) &&
        !unknown;
      hit =
        source.bundled && this.options.readBundled
          ? this.options.readBundled(url)
          : lasting && this.options.cache
            ? this.stored(full, this.options.cache)
            : this.download(full, unknown);
      // Soundfont files are shared by their zones; other files are decoded once.
      if (source.format === "webaudiofont") {
        this.files.set(full, hit);
        hit.catch(() => this.files.delete(full));
      }
    }
    return hit;
  }

  /** Cache first: the stored copy of `url`, else the network's, which is then stored. */
  private async stored(url: string, name: string): Promise<ArrayBuffer> {
    const store = await globalThis.caches?.open(name).catch(() => undefined);
    const hit = await store?.match(url).catch(() => undefined);
    if (hit?.ok) return hit.arrayBuffer();
    const bytes = await this.download(url);
    void store?.put(url, new Response(bytes.slice(0))).catch(() => {}); // full or unavailable (private windows): just not kept
    return bytes;
  }

  private async download(url: string, noStore = false): Promise<ArrayBuffer> {
    let response: Response;
    try {
      response = await this.fetcher(url, {
        credentials: "omit",
        referrerPolicy: "no-referrer",
        ...(noStore ? { cache: "no-store" as const } : {}),
      });
    } catch {
      throw new Error(`could not reach ${shortUrl(url)}`);
    }
    if (!response.ok)
      throw new Error(`${shortUrl(url)} answered ${response.status}`);
    const length = Number(response.headers.get("content-length") ?? 0);
    if (length > this.maxBytes)
      throw new Error(`${shortUrl(url)} is too large`);
    const reader = response.body?.getReader();
    if (!reader) {
      const buffer = await response.arrayBuffer();
      this.bytes += buffer.byteLength;
      return buffer;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      this.bytes += value.byteLength;
      if (size > this.maxBytes) {
        void reader.cancel();
        throw new Error(`${shortUrl(url)} is too large`);
      }
      chunks.push(value);
    }
    const out = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      out.set(chunk, at);
      at += chunk.byteLength;
    }
    return out.buffer;
  }

  private async decodeBytes(bytes: ArrayBuffer): Promise<SampleData> {
    const head = new Uint8Array(bytes, 0, Math.min(12, bytes.byteLength));
    const riff =
      String.fromCharCode(...head.slice(0, 4)) === "RIFF" &&
      String.fromCharCode(...head.slice(8, 12)) === "WAVE";
    if (isFlac(bytes)) return decodeFlac(bytes);
    const aiff = isAiff(bytes);
    if (riff || aiff) {
      try {
        return riff ? decodeWav(bytes) : decodeAiff(bytes);
      } catch (error) {
        // Unusual layouts (ADPCM WAV, μ-law AIFF-C, …): the platform decoder may know them.
        if (!this.decode) throw error;
      }
    }
    if (!this.decode) throw new Error("compressed audio needs a browser");
    return this.decode(bytes);
  }
}

const shortUrl = (url: string) => {
  const clean = url.replace(/^https?:\/\//, "");
  return clean.length > 60 ? `…${clean.slice(-57)}` : clean;
};

/** A file of a sample map: a list (variant `n`), a single file, or a note map. */
export function manifestFile(
  manifest: Manifest,
  name: string,
  n: number,
): string | undefined {
  if (name.startsWith("_")) return undefined;
  const entry = manifest.sounds[name];
  let file: unknown;
  if (typeof entry === "string") file = entry;
  else if (Array.isArray(entry) && entry.length)
    file =
      entry[((Math.round(n) % entry.length) + entry.length) % entry.length];
  else if (entry && typeof entry === "object") {
    // Pitched maps (`{ c3: file, e3: file }`): the file nearest to C3, as without a note.
    const values = Object.values(entry as Record<string, unknown>).flat();
    file = values[0];
  }
  if (typeof file !== "string" || !file) return undefined;
  if (/^https?:\/\//i.test(file)) return file;
  return manifest.base + file.replace(/^\.?\//, "");
}

/** The base64 audio of each zone of a WebAudioFont file, in zone order. */
export function webAudioFontZones(text: string): string[] {
  const zones: string[] = [];
  const pattern = /\bfile\s*:\s*(['"])([A-Za-z0-9+/=\s]*)\1/g;
  for (let m = pattern.exec(text); m; m = pattern.exec(text))
    zones.push(m[2]!.replace(/\s+/g, ""));
  return zones;
}

function base64Bytes(text: string): ArrayBuffer {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

/**
 * RIFF WAVE decoder: integer PCM (8, 16, 24, 32 bit) and 32/64-bit float, including the
 * extensible header. Channels beyond the second are dropped.
 */
export function decodeWav(data: ArrayBuffer): SampleData {
  const view = new DataView(data);
  const text = (start: number, len: number) =>
    String.fromCharCode(...new Uint8Array(data, start, len));
  if (view.byteLength < 12 || text(0, 4) !== "RIFF" || text(8, 4) !== "WAVE")
    throw new Error("Invalid WAV file.");
  let channels = 0,
    sr = 0,
    bits = 0,
    format = 0,
    start = 0,
    length = 0;
  for (let at = 12; at + 8 <= view.byteLength;) {
    const size = view.getUint32(at + 4, true),
      kind = text(at, 4);
    if (kind === "fmt " && size >= 16) {
      format = view.getUint16(at + 8, true);
      channels = view.getUint16(at + 10, true);
      sr = view.getUint32(at + 12, true);
      bits = view.getUint16(at + 22, true);
      if (format === 0xfffe && size >= 26)
        format = view.getUint16(at + 32, true);
    }
    if (kind === "data") {
      start = at + 8;
      // Some writers leave the size of a streamed file at 0 or too large.
      length = Math.min(size || Infinity, view.byteLength - start);
      break;
    }
    at += 8 + size + (size % 2);
  }
  const bytesPer = bits / 8;
  const known =
    (format === 1 && [8, 16, 24, 32].includes(bits)) ||
    (format === 3 && (bits === 32 || bits === 64));
  if (!known || channels < 1 || !sr || !start)
    throw new Error("Unsupported WAV layout.");
  const frames = Math.floor(length / (bytesPer * channels));
  if (frames < 1) throw new Error("Empty WAV file.");
  const read = (offset: number): number => {
    if (format === 3)
      return bits === 32
        ? view.getFloat32(offset, true)
        : view.getFloat64(offset, true);
    switch (bits) {
      case 8:
        return (view.getUint8(offset) - 128) / 128;
      case 16:
        return view.getInt16(offset, true) / 32768;
      case 24: {
        const v =
          view.getUint8(offset) |
          (view.getUint8(offset + 1) << 8) |
          (view.getInt8(offset + 2) << 16);
        return v / 8388608;
      }
      default:
        return view.getInt32(offset, true) / 2147483648;
    }
  };
  const left = new Float32Array(frames);
  const right = channels >= 2 ? new Float32Array(frames) : undefined;
  const stride = bytesPer * channels;
  for (let i = 0; i < frames; i++) {
    const at = start + i * stride;
    left[i] = read(at);
    if (right) right[i] = read(at + bytesPer);
  }
  return { sampleRate: sr, data: left, ...(right ? { right } : {}) };
}

function isAiff(data: ArrayBuffer): boolean {
  if (data.byteLength < 12) return false;
  const text = String.fromCharCode(...new Uint8Array(data, 0, 12));
  return text.startsWith("FORM") && /^AIF[FC]$/.test(text.slice(8));
}

/**
 * AIFF and AIFF-C decoder: big-endian integer PCM (8, 16, 24, 32 bit), little-endian 16-bit
 * (`sowt`) and 32/64-bit float. Channels beyond the second are dropped.
 */
export function decodeAiff(data: ArrayBuffer): SampleData {
  const view = new DataView(data);
  const text = (start: number, len: number) =>
    String.fromCharCode(...new Uint8Array(data, start, len));
  if (!isAiff(data)) throw new Error("Invalid AIFF file.");
  let channels = 0,
    frames = 0,
    bits = 0,
    sr = 0,
    codec = "NONE",
    start = 0;
  for (let at = 12; at + 8 <= view.byteLength;) {
    const size = view.getUint32(at + 4),
      kind = text(at, 4);
    if (kind === "COMM" && size >= 18) {
      channels = view.getUint16(at + 8);
      frames = view.getUint32(at + 10);
      bits = view.getUint16(at + 14);
      // 80-bit extended float: sign and exponent, then a 64-bit mantissa.
      const exponent = view.getUint16(at + 16) & 0x7fff;
      const mantissa =
        view.getUint32(at + 18) * 2 ** 32 + view.getUint32(at + 22);
      sr = Math.round(mantissa * 2 ** (exponent - 16383 - 63));
      if (text(8, 4) === "AIFC" && size >= 22) codec = text(at + 26, 4);
    }
    if (kind === "SSND") start = at + 16 + view.getUint32(at + 8);
    at += 8 + size + (size % 2);
  }
  const float = /^fl(32|64)$/i.test(codec);
  if (float) bits = codec.endsWith("32") ? 32 : 64;
  const little = codec === "sowt";
  const known =
    (codec === "NONE" && [8, 16, 24, 32].includes(bits)) ||
    (little && bits === 16) ||
    float;
  if (!known || channels < 1 || !sr || !start)
    throw new Error("Unsupported AIFF layout.");
  const bytesPer = bits / 8;
  const stride = bytesPer * channels;
  frames = Math.min(frames, Math.floor((view.byteLength - start) / stride));
  if (frames < 1) throw new Error("Empty AIFF file.");
  const read = (offset: number): number => {
    if (float)
      return bits === 32 ? view.getFloat32(offset) : view.getFloat64(offset);
    switch (bits) {
      case 8:
        return view.getInt8(offset) / 128;
      case 16:
        return view.getInt16(offset, little) / 32768;
      case 24:
        return (
          ((view.getInt8(offset) << 16) |
            (view.getUint8(offset + 1) << 8) |
            view.getUint8(offset + 2)) /
          8388608
        );
      default:
        return view.getInt32(offset) / 2147483648;
    }
  };
  const left = new Float32Array(frames);
  const right = channels >= 2 ? new Float32Array(frames) : undefined;
  for (let i = 0; i < frames; i++) {
    const at = start + i * stride;
    left[i] = read(at);
    if (right) right[i] = read(at + bytesPer);
  }
  return { sampleRate: sr, data: left, ...(right ? { right } : {}) };
}

export interface Prepared {
  score: ScoreV2;
  /** PCM for every asset the score still names. */
  samples: Record<string, SampleData>;
  /** Asset id → reason, for assets whose events were dropped. */
  failed: Record<string, string>;
  /** Display names of the failed assets. */
  missing: string[];
}

/**
 * Writes the loaded samples' metadata into a copy of the score, applies the deferred
 * `unit("c")` speeds and loop points, and drops events (and impulse responses) whose
 * sample failed to load or does not fit the engine's limits.
 */
export function prepareScore(
  compiled: {
    score: ScoreV2;
    sources?: Record<string, AssetSource>;
    deferred?: DeferredEvent[];
  },
  loaded: LoadResult,
): Prepared {
  const source = compiled.score;
  const assets = { ...(source.assets ?? {}) };
  const failed: Record<string, string> = { ...loaded.failed };
  const samples: Record<string, SampleData> = {};
  let budget = SAMPLE_BUDGET;
  for (const [id, asset] of Object.entries(assets)) {
    let pcm = loaded.samples[id];
    if (!pcm) {
      failed[id] ??= "not loaded";
      continue;
    }
    if (pcm.sampleRate < 8000 || pcm.sampleRate > 192000) {
      failed[id] = `unsupported sample rate ${pcm.sampleRate}`;
      continue;
    }
    if (pcm.data.length > MAX_ASSET_FRAMES)
      pcm = {
        sampleRate: pcm.sampleRate,
        data: pcm.data.subarray(0, MAX_ASSET_FRAMES),
        ...(pcm.right
          ? { right: pcm.right.subarray(0, MAX_ASSET_FRAMES) }
          : {}),
      };
    const values = pcm.data.length * (pcm.right ? 2 : 1);
    if (pcm.data.length < 2 || values > budget) {
      failed[id] =
        pcm.data.length < 2 ? "empty" : "too much sample data in one score";
      continue;
    }
    budget -= values;
    samples[id] = pcm;
    assets[id] = {
      ...asset,
      sampleRate: pcm.sampleRate,
      frames: pcm.data.length,
      channels: pcm.right ? 2 : 1,
    };
  }
  for (const id of Object.keys(failed)) delete assets[id];

  // Values that needed the sample's length.
  const events: EventV2[] = source.events.slice();
  for (const d of compiled.deferred ?? []) {
    const event = events[d.event];
    const pcm = samples[d.asset];
    if (!event || !pcm) continue;
    const seconds = pcm.data.length / pcm.sampleRate;
    const copy: EventV2 = { ...event, p: { ...event.p } };
    if (d.speed !== undefined) copy.p!.speed = d.speed * seconds;
    if (d.loop && "sample" in copy.src)
      copy.src = {
        ...copy.src,
        loop: [d.loop[0] * seconds, d.loop[1] * seconds],
      };
    events[d.event] = copy;
  }
  // Sustain loops must lie inside the sample as decoded (MP3 decoders may trim a little).
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!;
    if (!("sample" in e.src) || !e.src.loop) continue;
    const pcm = samples[e.src.sample];
    if (!pcm) continue;
    const length = pcm.data.length / pcm.sampleRate;
    const [a, b] = e.src.loop;
    if (a >= 0 && b > a && b <= length) continue;
    const end = Math.min(b, length);
    const start = Math.max(0, Math.min(a, end - 0.01));
    const { loop: _loop, ...src } = e.src;
    events[i] = {
      ...e,
      src: end - start >= 0.005 ? { ...src, loop: [start, end] } : src,
    };
  }
  const usable = (e: EventV2) =>
    "wave" in e.src ||
    ("sample" in e.src
      ? Object.hasOwn(assets, e.src.sample)
      : Object.hasOwn(assets, e.src.wavetable));
  const buses = source.buses.map((bus) => {
    const keep = (ir: string | undefined) =>
      ir === undefined || Object.hasOwn(assets, ir);
    if (keep(bus.ir) && (bus.changes ?? []).every((c) => keep(c.ir)))
      return bus;
    const copy = { ...bus };
    if (!keep(copy.ir)) delete copy.ir;
    if (copy.changes)
      copy.changes = copy.changes
        .map((c) => {
          if (keep(c.ir)) return c;
          const { ir: _ir, ...rest } = c;
          return rest;
        })
        .filter((c) => Object.keys(c).length > 1);
    return copy;
  });
  const missing = Object.keys(failed).map(
    (id) => source.assets?.[id]?.name ?? id,
  );
  return {
    score: { ...source, assets, buses, events: events.filter(usable) },
    samples,
    failed,
    missing,
  };
}

/** A Score v2 with its samples inline, for hosts that take one JSON file. */
export function packedScore(prepared: Prepared, indent?: number): string {
  const assets: Record<string, unknown> = {};
  for (const [id, asset] of Object.entries(prepared.score.assets ?? {})) {
    const pcm = prepared.samples[id];
    assets[id] = pcm
      ? {
          ...asset,
          data: Array.from(pcm.data, round),
          ...(pcm.right ? { right: Array.from(pcm.right, round) } : {}),
        }
      : asset;
  }
  return JSON.stringify({ ...prepared.score, assets }, null, indent);
}
const round = (x: number) => Math.round(x * 1e5) / 1e5;

export function wavBytes(
  channels: Float32Array[],
  sampleRate: number,
): ArrayBuffer {
  const frames = channels[0]?.length ?? 0,
    n = channels.length,
    bytes = frames * n * 2;
  const data = new ArrayBuffer(44 + bytes),
    v = new DataView(data);
  const str = (i: number, s: string) => {
    for (let j = 0; j < s.length; j++) v.setUint8(i + j, s.charCodeAt(j));
  };
  str(0, "RIFF");
  v.setUint32(4, 36 + bytes, true);
  str(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, n, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * n * 2, true);
  v.setUint16(32, n * 2, true);
  v.setUint16(34, 16, true);
  str(36, "data");
  v.setUint32(40, bytes, true);
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < n; c++)
      v.setInt16(
        44 + (i * n + c) * 2,
        Math.round(Math.max(-1, Math.min(1, channels[c]![i]!)) * 32767),
        true,
      );
  return data;
}
