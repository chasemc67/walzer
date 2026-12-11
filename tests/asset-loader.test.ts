import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AssetLoader,
  MAX_ASSET_FRAMES,
  decodeAiff,
  decodeWav,
  manifestFile,
  prepareScore,
  wavBytes,
  webAudioFontZones,
  type SampleData,
} from "../src/backends/assets.ts";
import { checkCompiled, compactLocations } from "../src/score/check.ts";
import {
  DIRT_LICENSE,
  MACHINES_LICENSE,
  type AssetSource,
} from "../src/score/samples.ts";
import { validateScore } from "../src/score/validate.ts";
import { compile, songCode } from "./helpers-v2.ts";
import { readFile } from "node:fs/promises";
import { missingText, nodePrepared } from "../scripts/program.ts";
import { decodeInNode } from "../scripts/decode.ts";

/** A fetch that serves `files` (URL → bytes or JSON) and counts requests. */
function fakeFetch(files: Record<string, ArrayBuffer | object | number>) {
  const calls: string[] = [];
  const fetch = async (url: string) => {
    calls.push(url);
    const body = files[url];
    if (body === undefined) return new Response("missing", { status: 404 });
    if (typeof body === "number") throw new TypeError("network down");
    return new Response(
      body instanceof ArrayBuffer ? body : JSON.stringify(body),
      { status: 200 },
    );
  };
  return { fetch, calls };
}
const tone = (frames: number, rate = 22050, value = 0.25) =>
  wavBytes([new Float32Array(frames).fill(value)], rate);

test("samples() maps load from their URLs, once per session, and fill in the asset table", async () => {
  const compiled = compile(
    songCode(
      `a: sound("thing thing:1 thing")`,
      "bars: 1",
      `samples({ thing: ["https://x.test/a.wav", "https://x.test/b.wav"] });`,
    ),
  );
  const { fetch, calls } = fakeFetch({
    "https://x.test/a.wav": tone(1000),
    "https://x.test/b.wav": tone(2000, 44100),
  });
  const loader = new AssetLoader({ fetch });
  const loaded = await loader.load(compiled.sources);
  assert.deepEqual(Object.keys(loaded.failed), []);
  const prepared = prepareScore(compiled, loaded);
  assert.deepEqual(validateScore(prepared.score, { requirePcm: true }), []);
  const assets = Object.values(prepared.score.assets!);
  assert.deepEqual(
    assets.map((a) => [a.sampleRate, a.frames, a.channels]).sort(),
    [
      [22050, 1000, 1],
      [44100, 2000, 1],
    ],
  );
  await loader.load(compiled.sources);
  assert.equal(calls.length, 2, "cached for the session");
});

test("a sample that fails to load drops only its events; the rest still plays", async () => {
  const compiled = compile(
    songCode(
      `a: sound("ok gone down ok"), b: note("c3").sound("sine")`,
      "bars: 1",
      `samples({ ok: "https://x.test/ok.wav", gone: "https://x.test/gone.wav", down: "https://down.test/x.wav" });`,
    ),
  );
  const { fetch } = fakeFetch({
    "https://x.test/ok.wav": tone(500),
    "https://down.test/x.wav": 0,
  });
  const loaded = await new AssetLoader({ fetch }).load(compiled.sources);
  assert.equal(Object.keys(loaded.failed).length, 2);
  assert.match(Object.values(loaded.failed).join(" "), /404/);
  assert.match(Object.values(loaded.failed).join(" "), /could not reach/);
  const prepared = prepareScore(compiled, loaded);
  assert.deepEqual(prepared.missing.sort(), ["down:0", "gone:0"]);
  assert.equal(prepared.score.events.length, 3, "two ok hits and the synth");
  assert.deepEqual(validateScore(prepared.score, { requirePcm: true }), []);
});

test("npm run render names the samples it would leave out; --fetch-samples decodes MP3 soundfonts", async () => {
  const compiled = compile(
    songCode(
      `a: sound("bd"), b: note("c5").sound("glockenspiel"), c: note("c5").sound("gm_flute")`,
    ),
  );
  const prepared = await nodePrepared(compiled);
  assert.deepEqual(missingText(prepared, compiled, false), [
    "2 on-demand sample(s) are not bundled (glockenspiel, gm_flute:0); add --fetch-samples to download them.",
  ]);
  // A sample map loaded by address may replace Walzer's own sounds: without it, say so.
  const mapped = compile(
    songCode(
      `a: sound("bd")`,
      "bars: 1",
      `samples("https://x.test/map.json");`,
    ),
  );
  assert.match(
    missingText(await nodePrepared(mapped), mapped, false).join(" "),
    /^1 sample map\(s\) were not loaded \(https:\/\/x\.test\/map\.json\).*--fetch-samples/,
  );
  // Still needed after fetching: it could not be loaded, and that fails the render too.
  assert.match(
    missingText(await nodePrepared(mapped), mapped, true).join(" "),
    /^1 sample map\(s\) could not be loaded \(https:\/\/x\.test\/map\.json\)/,
  );
  // Fetched: the soundfont's MP3 zones decode with Walzer's decoder (a 0.25 s sine at
  // 22.05 kHz, encoder delay trimmed); a sample that still fails is named with its reason.
  const mp3 = await readFile("tests/fixtures/sine-441hz-22050.mp3");
  const zone = `{file:'${mp3.toString("base64")}'}`;
  const font = Object.values(compiled.sources).find(
    (s) => s.format === "webaudiofont",
  )!;
  const { fetch } = fakeFetch({
    [font.url!]: new TextEncoder().encode(
      `var f={zones:[${Array(12).fill(zone).join(",")}]};`,
    ).buffer,
  });
  const loaded = await new AssetLoader({
    fetch,
    decode: decodeInNode,
    readBundled: async (path) => (await readFile(`public/${path}`)).buffer,
  }).load(compiled.sources);
  const flute = Object.entries(loaded.samples).filter(([id]) =>
    id.startsWith("gm/"),
  );
  assert.equal(flute.length, 1);
  for (const [id, pcm] of flute) {
    assert.equal(pcm.sampleRate, 22050, id);
    assert.equal(pcm.data.length, 5513, `${id}: gapless, 0.25 s`);
    assert.equal(pcm.right, undefined, `${id}: mono`);
  }
  const [failed, ...more] = missingText(
    prepareScore(compiled, loaded),
    compiled,
    true,
  );
  assert.match(
    failed!,
    /^1 sample\(s\) could not be loaded: glockenspiel \(.*\.wav answered 404\)\.$/,
  );
  assert.deepEqual(more, []);
  // Ogg Vorbis too, cut to its granule position; formats only browsers decode are named.
  const ogg = await readFile("tests/fixtures/sine-441hz-22050.ogg");
  const vorbis = await decodeInNode(ogg.buffer);
  assert.deepEqual([vorbis.sampleRate, vorbis.data.length], [22050, 5513]);
  const opus = new Uint8Array(64);
  opus.set(new TextEncoder().encode("OggS"));
  opus.set([1, 19], 26);
  opus.set(new TextEncoder().encode("OpusHead"), 28);
  for (const [bytes, error] of [
    [opus, /^Opus can only be decoded in a browser/],
    [new TextEncoder().encode("\0\0\0\x20ftypM4A "), /^AAC\/M4A/],
    [new TextEncoder().encode("hello"), /^not an audio file/],
  ] as const)
    await assert.rejects(decodeInNode(bytes.buffer as ArrayBuffer), {
      message: error,
    });
});

test("github: repositories resolve names through their sample map", async () => {
  const compiled = compile(
    songCode(
      `a: sound("zork:1 zork:5")`,
      "bars: 1",
      `samples('github:someone/kit');`,
    ),
  );
  const sources = Object.values(compiled.sources);
  assert.equal(sources.length, 2);
  assert.ok(
    sources.every(
      (s) =>
        s.manifests?.[0] ===
        "https://raw.githubusercontent.com/someone/kit/main/strudel.json",
    ),
  );
  const { fetch, calls } = fakeFetch({
    "https://raw.githubusercontent.com/someone/kit/main/strudel.json": {
      _base: "https://cdn.test/kit/",
      zork: ["zork/0.wav", "zork/1.wav"],
    },
    "https://cdn.test/kit/zork/1.wav": tone(300),
  });
  const loaded = await new AssetLoader({ fetch }).load(compiled.sources);
  // The variant wraps around the list: zork:5 is zork:1 of two files.
  assert.deepEqual(Object.keys(loaded.failed), []);
  assert.equal(calls.filter((c) => c.endsWith("strudel.json")).length, 1);
  assert.equal(
    manifestFile(
      { base: "https://b.test/", sounds: { x: "y.wav", z: { c3: "c.wav" } } },
      "z",
      0,
    ),
    "https://b.test/c.wav",
  );
});

test("WebAudioFont files are parsed for their zones and decoded with the platform decoder", async () => {
  const text = `var _tone_x={zones:[{midi:0,file:'AAEC'},{midi:0,file:"AwQF"}]};`;
  assert.deepEqual(webAudioFontZones(text), ["AAEC", "AwQF"]);
  const compiled = compile(songCode(`a: note("c4 c6").sound("gm_flute")`));
  const font = Object.values(compiled.sources).find(
    (s) => s.format === "webaudiofont",
  )!;
  assert.ok(font, "gm_flute loads on demand");
  const decoded: number[][] = [];
  const decode = async (bytes: ArrayBuffer): Promise<SampleData> => {
    decoded.push([...new Uint8Array(bytes)]);
    return { sampleRate: 48000, data: new Float32Array(100) };
  };
  const zones = Array.from(
    { length: 12 },
    (_, i) => `{file:'${btoa(String.fromCharCode(i, i, i))}'}`,
  );
  const { fetch, calls } = fakeFetch({
    [font.url!]: new TextEncoder().encode(`var f={zones:[${zones.join(",")}]};`)
      .buffer,
  });
  const loaded = await new AssetLoader({ fetch, decode }).load(
    compiled.sources,
  );
  assert.deepEqual(Object.keys(loaded.failed), []);
  assert.equal(calls.length, 1, "one file for all zones");
  const zoneIds = Object.values(compiled.sources).map((s) => s.zone);
  assert.deepEqual(
    decoded.map((d) => d[0]).sort(),
    zoneIds.map((z) => z!).sort(),
  );
});

test("deferred speeds in bars and loop points use the loaded length", async () => {
  const compiled = compile(
    songCode(
      `a: sound("brk").speed(1).set({ unit: "c" }),
       b: sound("brk").loop(1).loopBegin(0.25).loopEnd(0.75).gate(1)`,
      "bars: 1",
      `samples({ brk: "https://x.test/brk.wav" });`,
    ),
  );
  assert.equal(compiled.deferred.length, 2);
  const { fetch } = fakeFetch({ "https://x.test/brk.wav": tone(44100, 22050) });
  const prepared = prepareScore(
    compiled,
    await new AssetLoader({ fetch }).load(compiled.sources),
  );
  const [a, b] = prepared.score.events;
  assert.equal(a!.p!.speed, 2, "2 s sample at speed 1 (unit c): rate 2");
  assert.ok("sample" in b!.src);
  assert.deepEqual((b!.src as { loop?: number[] }).loop, [0.5, 1.5]);
});

test("oversized samples are cut to the engine's limit; WAV and AIFF variants decode", async () => {
  const compiled = compile(
    songCode(
      `a: sound("long")`,
      "bars: 1",
      `samples({ long: "https://x.test/l.wav" });`,
    ),
  );
  const id = Object.keys(compiled.sources)[0]!;
  const big = {
    sampleRate: 48000,
    data: new Float32Array(MAX_ASSET_FRAMES + 10),
  };
  const prepared = prepareScore(compiled, {
    samples: { [id]: big },
    failed: {},
  });
  assert.equal(prepared.score.assets![id]!.frames, MAX_ASSET_FRAMES);

  // 24-bit and 32-bit float WAV.
  const header = (format: number, bits: number, frames: number) => {
    const bytes = (bits / 8) * frames;
    const buffer = new ArrayBuffer(44 + bytes);
    const v = new DataView(buffer);
    const str = (i: number, s: string) =>
      [...s].forEach((c, j) => v.setUint8(i + j, c.charCodeAt(0)));
    str(0, "RIFF");
    v.setUint32(4, 36 + bytes, true);
    str(8, "WAVEfmt ");
    v.setUint32(16, 16, true);
    v.setUint16(20, format, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true);
    v.setUint16(34, bits, true);
    str(36, "data");
    v.setUint32(40, bytes, true);
    return { buffer, v };
  };
  const f = header(3, 32, 2);
  f.v.setFloat32(44, 0.5, true);
  f.v.setFloat32(48, -0.25, true);
  assert.deepEqual([...decodeWav(f.buffer).data], [0.5, -0.25]);
  const i24 = header(1, 24, 1);
  i24.v.setUint8(44, 0);
  i24.v.setUint8(45, 0);
  i24.v.setUint8(46, 0xc0); // −0.5
  assert.equal(decodeWav(i24.buffer).data[0], -0.5);

  // AIFF (16 and 24 bit) and AIFF-C (float, little-endian `sowt`): one stereo sine, made
  // with ffmpeg, decodes to the same values from each.
  const aiff = await Promise.all(
    ["s16be", "s24be", "f32be", "s16le"].map(async (codec) => {
      const file = await readFile(`tests/fixtures/sine-pcm_${codec}.aiff`);
      return [codec, decodeAiff(file.buffer)] as const;
    }),
  );
  const [, reference] = aiff[0]!;
  for (const [codec, pcm] of aiff) {
    assert.deepEqual([pcm.sampleRate, pcm.data.length], [11025, 110], codec);
    for (let i = 0; i < pcm.data.length; i++) {
      assert.ok(Math.abs(pcm.data[i]! - reference.data[i]!) < 1e-4, codec);
      assert.ok(Math.abs(pcm.right![i]! + pcm.data[i]!) < 1e-4, codec);
    }
  }
});

test("compiler replies are checked: URLs, references and spans", () => {
  const code = songCode(
    `a: sound("a b bd")`,
    "bars: 1",
    `samples({ a: "https://x.test/a.wav", b: "relative.wav" });`,
  );
  const compiled = compile(code);
  const { spans, events } = compactLocations(compiled.locations);
  const reply = { ...compiled, spans, events };
  const checked = checkCompiled(structuredClone(reply), code.length);
  const relative = Object.values(checked.sources).find(
    (s) => s.url === undefined && !s.bundled,
  );
  assert.ok(relative, "a relative URL only loses its sample");
  assert.equal(events.length, compiled.score.events.length);
  assert.ok(events.every((list) => list.length === 1));
  assert.throws(
    () =>
      checkCompiled(
        { ...structuredClone(reply), spans: [[5, code.length + 1]] },
        code.length,
      ),
    /source map/,
  );
  const bad = structuredClone(reply);
  bad.score.events[0]!.track = 7;
  assert.throws(() => checkCompiled(bad, code.length), /invalid score/);
  const bundled = structuredClone(reply);
  const id = Object.keys(bundled.sources).find(
    (k) => bundled.sources[k]!.bundled,
  )!;
  bundled.sources[id]!.url = "../../secret";
  assert.equal(checkCompiled(bundled, code.length).sources[id]!.url, undefined);
});

test("bundled samples come from <base>audio/ or another folder, versioned by their hash", async () => {
  const compiled = compile(songCode(`a: sound("kick snare")`));
  const ids = Object.keys(compiled.sources);
  assert.equal(ids.length, 2);
  for (const id of ids) {
    const source = compiled.sources[id]!;
    assert.equal(source.format, "flac");
    assert.match(source.hash ?? "", /^[0-9a-f]{12}$/);
  }
  const urls = (prefix: string) =>
    Object.fromEntries(
      ids.map((id) => {
        const s = compiled.sources[id]!;
        return [
          `${prefix}${s.url!.slice("audio/".length)}?v=${s.hash}`,
          tone(100),
        ];
      }),
    );
  const here = fakeFetch(urls("/app/audio/"));
  const local = await new AssetLoader({
    base: "/app/",
    fetch: here.fetch,
  }).load(compiled.sources);
  assert.deepEqual(local.failed, {});
  const cdn = fakeFetch(urls("https://cdn.test/walzer/"));
  const remote = await new AssetLoader({
    base: "/app/",
    audio: "https://cdn.test/walzer",
    fetch: cdn.fetch,
  }).load(compiled.sources);
  assert.deepEqual(remote.failed, {});
  assert.equal(cdn.calls.length, 2);
});

test("a song can start with the samples that have arrived; the rest are reported missing", async () => {
  const compiled = compile(
    songCode(
      `a: sound("a b")`,
      "bars: 1",
      `samples({ a: "https://x.test/a.wav", b: "https://x.test/b.wav" });`,
    ),
  );
  const { fetch } = fakeFetch({
    "https://x.test/a.wav": tone(100),
    "https://x.test/b.wav": tone(100),
  });
  const loader = new AssetLoader({ fetch });
  const [a] = Object.keys(compiled.sources).sort();
  assert.deepEqual(loader.available(compiled.sources).samples, {});
  await loader.load(compiled.sources, [a!]);
  const early = prepareScore(compiled, loader.available(compiled.sources));
  assert.equal(early.missing.length, 1);
  assert.ok(early.score.events.length > 0, "the loaded sound plays");
  await loader.load(compiled.sources);
  const full = prepareScore(compiled, loader.available(compiled.sources));
  assert.deepEqual(full.missing, []);
});

/** Runs `body` with a Cache Storage that keeps what is put into `store`. */
async function withCacheStorage(
  body: (store: Map<string, ArrayBuffer>) => Promise<void>,
) {
  const store = new Map<string, ArrayBuffer>();
  const cache = {
    match: async (url: string) =>
      store.has(url) ? new Response(store.get(url)!.slice(0)) : undefined,
    put: async (url: string, response: Response) =>
      void store.set(url, await response.arrayBuffer()),
  };
  const saved = (globalThis as { caches?: unknown }).caches;
  (globalThis as { caches?: unknown }).caches = { open: async () => cache };
  try {
    await body(store);
  } finally {
    (globalThis as { caches?: unknown }).caches = saved;
  }
}

test("only pinned files with a verified licence are kept in Cache Storage and read from it first; the rest is requested with no-store", async () => {
  await withCacheStorage(async (store) => {
    // Pinned to a commit: the same bytes forever. Only audio with a verified licence is
    // kept; the opt-in packs and samples() sources are fetched again each visit.
    const pin = (name: string) =>
      `https://raw.githubusercontent.com/o/r/${"a".repeat(40)}/${name}.wav`;
    const sources: Record<string, AssetSource> = {
      vcsl: { url: pin("vcsl"), format: "wav", license: "CC0-1.0" },
      dirt: { url: pin("dirt"), format: "audio", license: DIRT_LICENSE },
      tdm: { url: pin("tdm"), format: "audio", license: MACHINES_LICENSE },
      own: {
        url: pin("own"),
        format: "audio",
        license: "unknown (loaded by samples())",
      },
      moving: {
        url: "https://x.test/m.wav",
        format: "wav",
        license: "CC0-1.0",
      },
    };
    const files = Object.fromEntries(
      Object.values(sources).map((s) => [s.url!, tone(100)]),
    );
    const first = fakeFetch(files);
    await new AssetLoader({ fetch: first.fetch, cache: "t" }).load(sources);
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(
      [...store.keys()],
      [pin("vcsl")],
      "only the verified pinned file is kept",
    );
    // A new session: the kept file comes from the store, the others from the network.
    const second = fakeFetch(files);
    const loaded = await new AssetLoader({
      fetch: second.fetch,
      cache: "t",
    }).load(sources);
    assert.deepEqual(loaded.failed, {});
    assert.deepEqual(
      second.calls.sort(),
      [pin("dirt"), pin("own"), pin("tdm"), "https://x.test/m.wav"].sort(),
    );
  });

  // Audio without a verified licence is requested with no-store and never kept, also
  // when it comes from an older compile result.
  await withCacheStorage(async (store) => {
    const sha = "b".repeat(40);
    const sources: Record<string, AssetSource> = {
      // Verified and pinned: kept, fetched normally.
      "vcsl/x/0": {
        url: `https://raw.githubusercontent.com/sgossner/VCSL/${sha}/x.wav`,
        format: "wav",
        license: "CC0-1.0",
      },
      // The licence string earlier builds wrote for the opt-in packs.
      "old/legacy/0": {
        url: `https://raw.githubusercontent.com/o/r/${sha}/legacy.wav`,
        format: "audio",
        license: "none (fetched at runtime)",
      },
      // An opt-in pack's asset id.
      "dirt/arpy/0": {
        url: `https://raw.githubusercontent.com/o/r/${sha}/arpy.wav`,
        format: "audio",
        license: "CC0-1.0",
      },
      // An opt-in pack's repository URL.
      "a/0": {
        url: `https://raw.githubusercontent.com/tidalcycles/Dirt-Samples/${sha}/bd/x.wav`,
        format: "audio",
        license: "CC0-1.0",
      },
      "b/0": {
        url: `https://raw.githubusercontent.com/ritchse/tidal-drum-machines/${sha}/x.wav`,
        format: "audio",
        license: "CC0-1.0",
      },
    };
    const modes = new Map<string, RequestCache | undefined>();
    const fetch = async (url: string, init?: RequestInit) => {
      modes.set(url, init?.cache);
      return new Response(tone(100), { status: 200 });
    };
    const loaded = await new AssetLoader({ fetch, cache: "t" }).load(sources);
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(loaded.failed, {});
    const vcsl = sources["vcsl/x/0"]!.url!;
    assert.deepEqual(
      [...store.keys()],
      [vcsl],
      "only the verified file is kept",
    );
    for (const [id, source] of Object.entries(sources))
      assert.equal(
        modes.get(source.url!),
        id === "vcsl/x/0" ? undefined : "no-store",
        id,
      );
  });
});
