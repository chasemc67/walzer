# walzer

The audio engine of [Walzer](https://github.com/DominikScholz/walzer): a sample-accurate renderer for Walzer scores (Score v2 JSON) that plays music in a game or app without JavaScript, Web Audio or a DAW. The same engine runs in the browser as WebAssembly.

> **Early stage.** The score format and this API may still change between 0.x releases.

Songs are written in Walzer's JavaScript notation and compiled to Score v2 JSON with the [browser editor](https://dominikscholz.github.io/walzer/) (**JSON** export) or `npm run examples` in the repository.

```rust
use walzer::Engine;

// Main/loading thread. Match the mixer's actual sample rate.
let mut music = Engine::from_json(&score_json, 48_000.0)?;
music.set_intensity(0.3);

// Audio thread: fill any even-length interleaved stereo f32 buffer.
music.process(&mut output);
```

- **Real-time safe:** `Engine::process` opens no audio device and allocates no memory after load. Load, lock and drop engines off the audio thread.
- **Seamless looping, jumping and live replacement** of a running score, with effect tails carried across.
- **External samples:** pass recordings beside the score with `Engine::from_json_with` and `Sample::from_wav`.
- **C ABI:** the `cdylib` exports `music_*` functions; see `music_engine.h` and `examples/host.c`.
- **Firewheel:** the optional `firewheel` feature adds a `firewheel_node::MusicNode` (pulls in `triple_buffer` under MPL-2.0).
- **CLI:** `cargo install walzer` installs `music-render score.json out.wav`.

Full documentation: [docs/NATIVE.md](https://github.com/DominikScholz/walzer/blob/main/docs/NATIVE.md).

## License

MIT. The ZzFX port in `src/dsp/zzfx.rs` is also MIT; see `src/dsp/LICENSE-ZzFX.txt`.
