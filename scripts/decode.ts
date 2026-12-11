// Compressed audio → PCM in Node, with Walzer's own decoder (native/decode, built to
// scripts/decode.wasm by `npm run decode:build`): MP3 (soundfont zones, samples() files) and
// Ogg Vorbis. The browser decodes these with `decodeAudioData` and never loads this module.
// WAV, FLAC and AIFF never get here: src/backends/assets.ts decodes them itself.
import { readFile } from "node:fs/promises";
import type { Decoder, SampleData } from "../src/backends/assets.ts";

interface DecodeExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  decode_alloc: (length: number) => number;
  decode_free: (ptr: number, length: number) => void;
  decode_audio: (ptr: number, length: number) => number;
  decoded_rate: () => number;
  decoded_left: () => number;
  decoded_right: () => number;
}

let exports: Promise<DecodeExports> | undefined;
const load = () =>
  (exports ??= readFile(new URL("decode.wasm", import.meta.url))
    .then((bytes) => WebAssembly.instantiate(bytes))
    .then(({ instance }) => instance.exports as DecodeExports));

/** Formats a browser may decode but this decoder does not, recognised by their header. */
export function unsupportedFormat(bytes: ArrayBuffer): string | undefined {
  const b = new Uint8Array(bytes, 0, Math.min(64, bytes.byteLength));
  const text = (from: number, to: number) =>
    String.fromCharCode(...b.subarray(from, to));
  if (text(0, 4) === "OggS") {
    const header = 27 + (b[26] ?? 0);
    if (text(header, header + 8) === "OpusHead") return "Opus";
    if (text(header + 1, header + 7) !== "vorbis") return "this Ogg codec";
  }
  if (text(4, 8) === "ftyp") return "AAC/M4A (MP4 audio)";
  // ADTS AAC: a frame sync like MP3's, with the layer bits 00.
  if (b[0] === 0xff && ((b[1] ?? 0) & 0xf6) === 0xf0) return "AAC (ADTS)";
  if (text(0, 4) === "\x1aE\xdf\xa3") return "WebM/Matroska";
  if (text(0, 4) === "caff") return "CAF";
  if (text(0, 4) === "RIFF" && text(8, 12) === "WAVE")
    return "this WAV codec (compressed WAV)";
  if (text(0, 4) === "FORM" && /^AIF[FC]$/.test(text(8, 12)))
    return "this AIFF codec (compressed AIFF-C)";
  return undefined;
}

/** Decodes MP3 or Ogg Vorbis at the file's own sample rate; rejects anything else. */
export const decodeInNode: Decoder = async (bytes) => {
  const unsupported = unsupportedFormat(bytes);
  if (unsupported)
    throw new Error(`${unsupported} can only be decoded in a browser`);
  const wasm = await load();
  const ptr = wasm.decode_alloc(bytes.byteLength);
  try {
    new Uint8Array(wasm.memory.buffer, ptr, bytes.byteLength).set(
      new Uint8Array(bytes),
    );
    const frames = wasm.decode_audio(ptr, bytes.byteLength);
    if (!frames)
      throw new Error(
        "not an audio file this script reads (WAV, FLAC, AIFF, MP3, Ogg Vorbis)",
      );
    const channel = (at: number) =>
      new Float32Array(wasm.memory.buffer, at, frames).slice();
    const right = wasm.decoded_right();
    const out: SampleData = {
      sampleRate: wasm.decoded_rate(),
      data: channel(wasm.decoded_left()),
    };
    if (right) out.right = channel(right);
    return out;
  } finally {
    wasm.decode_free(ptr, bytes.byteLength);
  }
};
