import { readFile, writeFile, readdir, mkdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { createHash } from "node:crypto";

function cargo(...args) {
  const result = spawnSync("bash", ["scripts/cargo.sh", ...args], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout;
}
const metadata = JSON.parse(
  cargo(
    "metadata",
    "--format-version",
    "1",
    "--locked",
    "--filter-platform",
    "x86_64-unknown-linux-gnu",
    "--features",
    "firewheel",
  ),
);
function packages(args, edges = "normal,build") {
  const tree = cargo(
    "tree",
    "--locked",
    "--edges",
    edges,
    "--prefix",
    "none",
    "--format",
    "{p}",
    ...args,
  );
  return new Set(
    tree.split("\n").map((line) => {
      const match = line.match(/^(\S+) v(\S+)/);
      return match ? `${match[1]}@${match[2]}` : "";
    }),
  );
}
const engine = ["-p", "walzer"];
const native = packages(engine),
  wasm = packages([...engine, "--target", "wasm32-unknown-unknown"]),
  firewheel = packages([...engine, "--features", "firewheel"]),
  // What the browser's engine is compiled from: no build scripts, no proc macros.
  shipped = packages(
    [...engine, "--target", "wasm32-unknown-unknown"],
    "normal,no-proc-macro",
  ),
  // The audio decoder of the Node scripts (native/decode); neither the engine nor the page
  // has it.
  decoder = packages([
    "-p",
    "walzer-decode",
    "--target",
    "wasm32-unknown-unknown",
  ]);
const defaultPackages = new Set([...native, ...wasm]);
// Source code adapted from projects that are not packages. Each keeps its copyright line
// and licence; `file` holds the full licence text, printed in both notice files.
const ADAPTED_SCOPE = "Rust/WASM (adapted source code)";
const adapted = [
  {
    name: "ZzFX",
    version: "unversioned",
    license: "MIT",
    source: "https://github.com/KilledByAPixel/ZzFX",
    scope: ADAPTED_SCOPE,
    web: true,
    file: "native/src/dsp/LICENSE-ZzFX.txt",
    copyright: "Copyright (c) 2019 Frank Force",
    used: "native/src/dsp/zzfx.rs: the z_* voices and the zzfx control of the engine.",
    changes:
      "Changes: a Rust port of the ZzFX sample generator, restructured to render one frame\nat a time, with seeded noise and an added square shape; ZzFX's filter parameter is\nleft out.",
  },
];
const deps = [...adapted];
for (const pkg of metadata.packages) {
  const id = `${pkg.name}@${pkg.version}`;
  if (
    pkg.name === "walzer" ||
    pkg.name === "walzer-decode" ||
    (!defaultPackages.has(id) && !firewheel.has(id) && !decoder.has(id))
  )
    continue;
  deps.push({
    name: pkg.name,
    version: pkg.version,
    license: pkg.license,
    path: path.dirname(pkg.manifest_path),
    source: `https://crates.io/crates/${pkg.name}/${pkg.version}`,
    scope: defaultPackages.has(id)
      ? "Rust/WASM (includes build dependencies)"
      : firewheel.has(id)
        ? "Optional Firewheel"
        : "Node scripts (audio decoder of npm run render, not in the engine)",
    web: shipped.has(id),
  });
}
const lock = JSON.parse(await readFile("package-lock.json", "utf8"));
// Start with the editor's direct dependencies and follow the lockfile. Their
// code ships in the page, and the library also bundles the JavaScript parser and
// Tonal's scale dictionary and voicing packages.
const bundled = new Set();
function includeBundled(directory) {
  if (bundled.has(directory)) return;
  const pkg = lock.packages[directory];
  if (!pkg) throw new Error(`Missing bundled dependency: ${directory}`);
  bundled.add(directory);
  for (const name of Object.keys(pkg.dependencies ?? {})) {
    let parent = directory;
    while (parent && !lock.packages[`${parent}/node_modules/${name}`])
      parent = parent.slice(
        0,
        Math.max(0, parent.lastIndexOf("/node_modules/")),
      );
    includeBundled(`${parent ? `${parent}/` : ""}node_modules/${name}`);
  }
}
for (const name of Object.keys(lock.packages[""].devDependencies))
  if (
    /^@(?:codemirror|lezer|tonaljs)\//.test(name) ||
    name === "@phosphor-icons/core"
  )
    includeBundled(`node_modules/${name}`);
for (const [directory, pkg] of Object.entries(lock.packages))
  if (directory && (!pkg.dev || bundled.has(directory))) {
    const info = JSON.parse(
      await readFile(`${directory}/package.json`, "utf8"),
    );
    deps.push({
      name: info.name,
      version: pkg.version,
      license: info.license,
      path: directory,
      source: `https://www.npmjs.com/package/${info.name}/v/${pkg.version}`,
      scope: "Browser editor",
      web: true,
    });
  }
deps.sort(
  (a, b) =>
    a.scope.localeCompare(b.scope) ||
    a.name.localeCompare(b.name) ||
    a.version.localeCompare(b.version),
);
const allowed = new Set([
  "MIT",
  "Apache-2.0",
  "Apache-2.0 WITH LLVM-exception",
  "0BSD",
  "Zlib",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Unlicense",
  "Unicode-3.0",
]);
for (const dep of deps) {
  const ids = dep.license.replace(/[()]/g, "").split(/\s+(?:AND|OR)\s+|\//);
  const special =
    dep.scope === "Optional Firewheel" &&
    dep.name === "triple_buffer" &&
    dep.license === "MPL-2.0";
  if (!special && ids.some((id) => !allowed.has(id)))
    throw new Error(`Unreviewed license: ${dep.name}: ${dep.license}`);
}
let notices =
  "WALZER — THIRD PARTY NOTICES\n\nGenerated from the locked dependencies by npm run licenses.\nWalzer's own code, original compositions and generated sample assets are MIT licensed.\nAdapted source code (ZzFX, MIT) keeps its own notice: see ADAPTED SOURCE CODE below.\nImported sp-*.flac, VCSL and vocal-chop assets retain CC0-1.0; provenance and text follow below.\nBundled audio is stored as lossless FLAC; a conversion note that names WAV describes the\nPCM16 step before that encoding.\nImported soundfont data, uzu-drumkit and pulse-kick retain their own notices below.\nDependencies retain the licenses below. Optional Firewheel is not part of the\ndefault native/WASM engine; it introduces triple_buffer under MPL-2.0.\nBuild-time crates are included conservatively. Where dual licensed, the MIT\noption may be used. unicode-ident also requires the Unicode notice.\n\n";
const samples = JSON.parse(
  await readFile("public/audio/CC0-SOURCES.json", "utf8"),
);
notices +=
  "IMPORTED AUDIO — CC0-1.0\nOnly audio assets are reused from Sonic Pi; no engine code is included.\n\n";
for (const sample of samples) {
  if (sample.license !== "CC0-1.0")
    throw new Error(`Unreviewed sample license: ${sample.id}`);
  const hash = createHash("sha256")
    .update(await readFile(`public/audio/${sample.file}`))
    .digest("hex");
  if (hash !== sample.sha256)
    throw new Error(`Sample hash mismatch: ${sample.file}`);
  notices += `${sample.file} — ${sample.author ?? "See upstream provenance"}\nSource: ${sample.source}\nOriginal: ${sample.originalSource}\nLicense evidence: ${sample.licenseEvidence}\nSHA-256: ${sample.sha256}\n${sample.conversion}\n\n`;
}
notices += await readFile("public/audio/LICENSE-CC0.txt", "utf8");
for (const [manifest, heading] of [
  ["VCSL-SOURCES.json", "VCSL (Versilian Community Sample Library)"],
  ["VOX-SOURCES.json", "Freesound vocal chops"],
]) {
  const assets = JSON.parse(await readFile(`public/audio/${manifest}`, "utf8"));
  notices += `\nIMPORTED AUDIO — ${heading} — CC0-1.0\n\n`;
  for (const asset of assets) {
    const file = asset.asset ?? asset.file;
    const expected = asset.assetSha256 ?? asset.sha256;
    if (asset.license !== "CC0-1.0")
      throw new Error(`Unreviewed sample license: ${file}`);
    const hash = createHash("sha256")
      .update(await readFile(`public/audio/${file}`))
      .digest("hex");
    if (hash !== expected) throw new Error(`Sample hash mismatch: ${file}`);
    notices += `${file}${asset.author ? ` — ${asset.author}` : ""}\nSource: ${asset.originalSource ?? asset.source}\nLicense evidence: ${asset.licenseEvidence}\nSHA-256: ${expected}\n${asset.conversion}\n\n`;
  }
}
const uzu = JSON.parse(await readFile("public/audio/UZU-SOURCES.json", "utf8"));
notices +=
  "\nIMPORTED AUDIO — uzu-drumkit — Unlicense\nWalzer's default drum sounds (bd sd hh oh cp rim …). The kit's break (brk/) is not included.\n\n";
for (const asset of uzu) {
  if (asset.license !== "Unlicense")
    throw new Error(`Unreviewed sample license: ${asset.file}`);
  const hash = createHash("sha256")
    .update(await readFile(`public/audio/${asset.file}`))
    .digest("hex");
  if (hash !== asset.sha256)
    throw new Error(`Sample hash mismatch: ${asset.file}`);
  notices += `${asset.file} — ${asset.author}\nSource: ${asset.source}\nSource SHA-256: ${asset.sourceSha256}\nSHA-256: ${asset.sha256}\n${asset.conversion}\n\n`;
}
notices +=
  "\nSAMPLES LOADED AT RUNTIME (NOT BUNDLED)\nVCSL (CC0-1.0) and FluidR3 soundfonts (MIT, webaudiofontdata) beyond the bundled ones\nare fetched from pinned GitHub revisions when a song names them.\nDirt-Samples (github.com/tidalcycles/Dirt-Samples) has no collection-wide licence (some\nfolders carry their own terms) and the drum machines pack\n(github.com/geikha/tidal-drum-machines) publishes none. Walzer ships only file lists of\nthem (src/score/packs/). Their sounds\nresolve only in a song that loads the pack with samples('github:...'); the player then\nfetches them from GitHub at runtime, does not write them to its sample cache and requests\nthem with no-store. Exports of such a song (score\nJSON with samples, WAV) contain their audio: do not ship those.\n\n";
const fonts = JSON.parse(
  await readFile("public/audio/SOUNDFONT-SOURCES.json", "utf8"),
);
notices +=
  "\nIMPORTED INSTRUMENT DATA\nConverted offline from pinned WebAudioFont data files of webaudiofontdata\n(github.com/felixroos/webaudiofontdata). No WebAudioFont player code is bundled.\nThe webaudiofontdata files are published under MIT. FluidR3 is MIT (see LICENSE-FluidR3.txt).\nDo not describe these recordings collectively as CC0 or wholly original Walzer assets.\n\n";
for (const asset of fonts) {
  const hash = createHash("sha256")
    .update(await readFile(`public/audio/${asset.asset}`))
    .digest("hex");
  if (hash !== asset.assetSha256)
    throw new Error(`Instrument hash mismatch: ${asset.asset}`);
  notices += `${asset.id}, zone ${asset.zone ?? "one-shot"}: ${asset.asset}\n${asset.license}\nSource: ${asset.source ?? asset.url}\nSource SHA-256: ${asset.sourceSha256 ?? asset.sha256}\nAsset SHA-256: ${asset.assetSha256}\n\n`;
}
for (const file of [
  "LICENSE-WebAudioFont.txt",
  "LICENSE-FluidR3.txt",
  "LICENSE-Uzu.txt",
])
  notices += `--- ${file} ---\n${await readFile(`public/audio/${file}`, "utf8")}\n`;
// Each dependency's license files. Many crates carry the same Apache-2.0 or MIT text
// word for word; it is printed once and later copies point back to it.
for (const dep of adapted)
  dep.texts = [[path.basename(dep.file), await readFile(dep.file, "utf8")]];
for (const dep of deps) {
  if (dep.file) continue;
  let licensePath = dep.path;
  if (dep.name.startsWith("firewheel-")) {
    // These crates inherit the workspace license but omit its text from their tarball.
    const root = deps.find(
      (d) => d.name === "firewheel" && d.version === dep.version,
    );
    const ownVcs = JSON.parse(
      await readFile(path.join(dep.path, ".cargo_vcs_info.json"), "utf8"),
    );
    const rootVcs = JSON.parse(
      await readFile(path.join(root.path, ".cargo_vcs_info.json"), "utf8"),
    );
    if (ownVcs.git.sha1 !== rootVcs.git.sha1)
      throw new Error("Firewheel workspace revisions differ");
    licensePath = root.path;
  }
  const entries = await readdir(licensePath, { withFileTypes: true });
  const files = entries
    .filter(
      (e) =>
        e.isFile() &&
        /^(licen[sc]e|copying|copyright|notice)([._-]|$)/i.test(e.name),
    )
    .map((e) => e.name)
    .sort();
  if (files.length === 0)
    throw new Error(`No license text found for ${dep.name}`);
  dep.texts = [];
  for (const file of files)
    dep.texts.push([
      file,
      await readFile(path.join(licensePath, file), "utf8"),
    ]);
}
function dependencyNotices(list) {
  const first = new Map();
  let out = "";
  for (const dep of list) {
    out += `\n${"=".repeat(72)}\n${dep.name} ${dep.version}\n${dep.scope}\n${dep.source}\nDeclared license: ${dep.license}\n\n`;
    for (const [file, text] of dep.texts) {
      const key = text.split(/\s+/).join(" ").trim();
      const seen = first.get(key);
      if (seen)
        out += `--- ${file}: word for word the text of ${seen} above ---\n`;
      else {
        first.set(key, `${dep.name} ${dep.version} (${file})`);
        out += `--- ${file} ---\n${text}\n`;
      }
    }
  }
  return out;
}
/** Adapted source code: where it is used, what changed, and its full licence text. */
function adaptedNotices() {
  let out = `\nADAPTED SOURCE CODE\nWalzer's engine contains code adapted from these projects. Each part keeps its\ncopyright notice and licence; the rest of Walzer's own code is MIT.\n`;
  for (const dep of adapted) {
    out += `\n${"=".repeat(72)}\n${dep.name}\n${dep.source}\n${dep.copyright}\nLicense: ${dep.license}\nUsed in ${dep.used}\n${dep.changes}\n\n`;
    for (const [file, text] of dep.texts) out += `--- ${file} ---\n${text}\n`;
  }
  return out;
}
notices += adaptedNotices();
notices += dependencyNotices(deps.filter((dep) => !dep.file));

// The page's own notices: what a visitor's browser runs and plays, without the per-file
// provenance (CC0 asks for none; the manifests in public/audio keep it).
let web = `WALZER — CREDITS AND LICENSES

Walzer's own code, example songs and sounds are MIT licensed. Third-party parts keep
their own licenses: the z_* synth ported from ZzFX (MIT) and the sounds below.

SOUNDS
uzu-drumkit: the drum kit (bd sd hh oh cp rim …). Unlicense.
VCSL, the Versilian Community Sample Library: the grand piano, vibraphone, harp,
  marimba, kalimba, timpani, gong and other instruments. CC0-1.0.
Sonic Pi's samples, from Freesound: kick, snare, hat, crash, tom, snap, swoosh. CC0-1.0.
Vocal chops by f-r-a-g-i-l-e, from Freesound: voxAh, voxOh, voxEh, voxOo. CC0-1.0.
FluidR3 GM soundfont, as WebAudioFont data from webaudiofontdata
  (github.com/felixroos/webaudiofontdata): piano, pad and brass zones. MIT.
Fetched only when a song names them: further VCSL and FluidR3 instruments (same licenses).
Opt-in, never shipped: Dirt-Samples (no collection-wide license) and the drum machines
  pack (no license published), only in songs that load them with samples('github:...');
  fetched with no-store and not written to the sample cache.
Every file's source and checksum: public/audio/*-SOURCES.json in Walzer's repository.

`;
for (const file of [
  "LICENSE-WebAudioFont.txt",
  "LICENSE-FluidR3.txt",
  "LICENSE-Uzu.txt",
])
  web += `--- ${file} ---\n${await readFile(`public/audio/${file}`, "utf8")}\n`;
web += adaptedNotices();
const webDeps = deps.filter((dep) => dep.web && !dep.file);
web += `\nSOFTWARE\nThe engine (Rust, compiled to WebAssembly) and the editor use these ${webDeps.length} libraries.\n`;
web += dependencyNotices(webDeps);

await mkdir("docs", { recursive: true });
// Normalize line endings/spacing only; retain all upstream license wording.
notices =
  notices
    .replace(/\r\n/g, "\n")
    .replace(/[\t ]+$/gm, "")
    .trimEnd() + "\n";
const tidy = (text) =>
  text
    .replace(/\r\n/g, "\n")
    .replace(/[\t ]+$/gm, "")
    .trimEnd() + "\n";
await writeFile("THIRD_PARTY_NOTICES.txt", notices);
await writeFile("public/THIRD_PARTY_NOTICES.txt", tidy(web));
await writeFile(
  "docs/dependencies.json",
  JSON.stringify(
    deps.map(({ path, texts, file, copyright, used, changes, ...dep }) => dep),
    null,
    2,
  ) + "\n",
);
console.log(
  `Audited ${deps.length} dependencies. Default build: permissive licenses. Optional Firewheel: one MPL-2.0 dependency. Notices generated.`,
);
