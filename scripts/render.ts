// Renders a composition to a WAV file: one loop (or --loops=N) plus the tail that rings out.
//   npm run render -- examples/x.music.js [--wasm] [--intensity=0.7] [--loops=2] [--tail=4]
//     [--fetch-samples] [--allow-missing]
// Bundled samples only, unless --fetch-samples downloads the on-demand ones too. A song with
// samples that did not load is an error; --allow-missing renders it without their notes.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { basename } from "node:path";
import { spawnSync } from "node:child_process";
import {
  compileSong,
  missingText,
  nodePrepared,
  sampleDir,
  unverifiedText,
} from "./program.ts";
import { renderWasmScore } from "../src/backends/wasm-runtime.ts";
import { wavBytes } from "../src/backends/assets.ts";
import { exportTail } from "../src/backends/timing.ts";

const args = process.argv.slice(2);
const option = (name: string) =>
  args.find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1];
const FLAGS = ["--wasm", "--fetch-samples", "--allow-missing"];
for (const arg of args)
  if (
    arg.startsWith("--") &&
    !FLAGS.includes(arg) &&
    !/^--(intensity|loops|tail)=/.test(arg)
  )
    throw new Error(`Unknown option: ${arg}`);
const file =
  args.find((arg) => !arg.startsWith("--")) ??
  "examples/melange-fable.music.js";
const mode = args.includes("--wasm") ? "wasm" : "native";
const intensity = Number(option("intensity") ?? 0.7);
if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1)
  throw new Error("Intensity must be between 0 and 1.");
const loops = Number(option("loops") ?? 1);
if (!Number.isInteger(loops) || loops < 1 || loops > 64)
  throw new Error("Loops must be a whole number from 1 to 64.");

const fetchSamples = args.includes("--fetch-samples");
const compiled = await compileSong(await readFile(file, "utf8"), {
  fetch: fetchSamples,
});
for (const warning of compiled.warnings) console.warn(`warning: ${warning}`);
const prepared = await nodePrepared(compiled, { fetch: fetchSamples });
const missing = missingText(prepared, compiled, fetchSamples);
if (missing.length && !args.includes("--allow-missing")) {
  console.error(
    `error: some notes would be missing from the render.\n${missing.join("\n")}\nAdd --allow-missing to render without them.`,
  );
  process.exit(1);
}
for (const line of missing)
  console.warn(`warning: ${line} Rendering without them.`);
const unverified = unverifiedText(prepared);
if (unverified) console.warn(`warning: ${unverified}`);
const tail = Number(option("tail") ?? exportTail(prepared.score));
if (!(tail >= 0 && tail <= 15)) throw new Error("Tail must be 0–15 seconds.");

await mkdir("artifacts", { recursive: true });
const stem = basename(file).replace(/\.music\.js$|\.js$/, ""),
  suffix = `${option("intensity") ? `-intensity-${intensity}` : ""}${mode === "wasm" ? "-wasm" : ""}`,
  output = `artifacts/${stem}${suffix}.wav`;
if (mode === "native") {
  // The score alone: the renderer reads the recordings it names from a folder of links.
  const json = `artifacts/${stem}.score.json`;
  await writeFile(json, JSON.stringify(prepared.score));
  const dir = await sampleDir(prepared, compiled, `artifacts/samples/${stem}`);
  const result = spawnSync(
    "target/release/music-render",
    [
      json,
      output,
      "48000",
      String(intensity),
      dir,
      "--loops",
      String(loops),
      "--tail",
      String(tail),
    ],
    { stdio: "inherit" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
} else {
  const module = await WebAssembly.compile(
    await readFile("public/engine/music-engine.wasm"),
  );
  const channels = await renderWasmScore(
    new TextEncoder().encode(JSON.stringify(prepared.score)),
    module,
    { samples: prepared.samples, intensity, loops, tail },
  );
  await writeFile(output, Buffer.from(wavBytes(channels, 48000)));
  console.log(output);
}
