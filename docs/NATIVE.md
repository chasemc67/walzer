# Native integration

Compile a song to Score v2 JSON (`"version": 2`) with `npm run examples` or the editor's **JSON** export. The native Rust runtime plays scores directly without JavaScript, Web Audio or a DAW.

A packed JSON spells every sample float out as text (~8× WAV size) and is capped at 64 MiB. For songs with long recordings (such as the grand piano), keep only the score in JSON and pass PCM beside it. Browser playback, the timeline preview and `npm run render` all load this way. One load takes up to 256 assets of at most 30 seconds each (17.28 million sample values total).

## Rust host

```rust
use walzer::Engine;

// Main/loading thread. Match the game mixer's actual sample rate.
let mut music = Engine::from_json(&score_json, 48_000.0)?;
music.set_intensity(0.3);

// Audio thread: process any even-length interleaved stereo buffer.
music.process(&mut output);
```

- **External samples:** Use `Engine::from_json_with(json, rate, samples, None)` where `samples` maps each asset id to an `Arc<Sample>`. `Sample::from_wav(bytes)` decodes PCM16 WAV. Bundled samples in `public/audio/` are lossless FLAC; decode them with any FLAC decoder (such as `claxon`) or convert once to WAV (`ffmpeg -i x.flac x.wav`).
- **Real-time safety:** `Engine::process` writes stereo f32 audio, opens no audio device, and allocates no memory after load (verified by an allocator-counting test). Keep each engine on one audio thread; deliver `set_intensity(0.0..=1.0)` and `set_track_trim(index, 0.0..=4.0)` via your host's command queue between render blocks (gains smooth over ~20 ms). Never load, lock or drop an engine inside the audio callback.
- **Looping and transport:** A looping score wraps seamlessly across passes with notes, delays and reverb tails carried over (`length_frames()` is `u64::MAX` until `finish_after(loops, tail)` requests a final pass and ring-out tail). Timeline frames increase monotonically across passes; `position()` reports the frame within the current loop and `loop_count()` the completed passes.
- **Jumping:** `Engine::jump(frame)` moves to any timeline frame without allocating, picking up notes already held there with a 5 ms fade-in. Because `jump` stops prior voices abruptly and clears delay/reverb buffers, either crossfade from a second engine or pre-warm one off the audio thread (jump a few seconds before the target, `process` to the target, call `cut(target)` and `fade_voices()`, then mix its tail with the main engine).
- **Live replacement:** Build the new engine with `Engine::from_json_sharing(json, rate, &running)` to share already-loaded samples and copy identical convolution rooms. At the handover boundary (a bar line; a bar lasts `60 · beatsPerBar / bpm` seconds), call `running.cut(boundary)` and `replacement.seek(frame, boundary)`. Sum both engines until `running.active_voices()` reaches zero and its effect tail decays, then drop `running`. In-place single-engine transitions remain future work.
- **Sample rates:** Output rates from 1,000 to 96,000 Hz are accepted (the browser timeline uses 2,000 Hz for coarse previews; hosts should use the audio device's rate, and WAV export defaults to 48,000 Hz). Minimum sample-asset rate is 8,000 Hz.

## Command-line rendering

```sh
npm run native:build
./target/release/music-render score.json out.wav [rate] [intensity] [samples-dir] --loops N --tail S
```

`music-render` renders `N` passes of a looping score (default 1) plus its tail (default: the score's `tail`). When asset PCM is not inline, pass `<samples-dir>` containing `<asset-id>.wav` PCM16 files (`npm run render` prepares this folder automatically from bundled FLACs).

## C, C++ and game engines

`npm run native:build` produces `target/release/libwalzer.so` on Linux (`.dylib` on macOS, `.dll` on Windows; only Linux has been built and tested so far). Use [native/music_engine.h](../native/music_engine.h) and the minimal C host in [native/examples/host.c](../native/examples/host.c):

```sh
cc native/examples/host.c -Ltarget/release -lwalzer \
  -Wl,-rpath,"$PWD/target/release" -o artifacts/music-host
./artifacts/music-host artifacts/melange-fable.json
```

`scripts/cc.sh` uses a local Zig compiler in `.tools/zig/` when no system C compiler is installed.

- **Rendering:** `music_render(handle, frames)` returns engine-owned interleaved stereo floats for 0–4096 frames. Copy them out before the next call on that handle; never free the pointer. Serialize all access to a given handle.
- **Loading & errors:** Stage external recordings with `music_sample(handle, id, id_len, rate, left, right, frames)` (`right` is `NULL` for mono) before `music_load` or `music_load_live`. `music_load` returns `0` on success or `-1` on error (keeping any previous engine intact); read UTF-8 error text with `music_error_ptr` and `music_error_len`.
- **Controls & queries:** `music_intensity`, `music_track_trim`, `music_position` (seconds), `music_frame` (timeline frames), `music_loop_count`, `music_looping`, `music_loop_seconds`, `music_version`, `music_ended`, `music_finish_after`.
- **Jump & handover:** `music_jump`, `music_fade_voices`, `music_load_live`, `music_seek`, `music_cut`, `music_active_voices` (frames are `double` so JavaScript hosts avoid `BigInt`).

## Optional Firewheel adapter

```toml
walzer = { version = "0.1", features = ["firewheel"] }
```

Uses Firewheel 0.14 (with device and codec default features disabled) and exposes a zero-input, stereo-output `MusicNode`:

```rust
use walzer::firewheel_node::{MusicNode, MusicConfig};
use firewheel::diff::Diff;

let old = MusicNode { intensity: 0.3 };
let config = MusicConfig { program: score_json.into(), samples: Default::default() };
let id = context.add_node(old, Some(config))?;
context.connect(id, context.graph_out_node_id(), &[(0, 0), (1, 1)], false)?;
context.update()?;

let new = MusicNode { intensity: 0.8 };
new.diff(&old, Default::default(), &mut context.event_queue(id));
context.update()?;
```

See [native/tests/firewheel.rs](../native/tests/firewheel.rs) for a headless graph test. Enabling the `firewheel` feature pulls in `triple_buffer` under MPL-2.0; keep it disabled if you require strictly permissive dependencies (see [LICENSING.md](LICENSING.md)).
