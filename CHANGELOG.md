# Changelog

Notable changes to Walzer, newest first. The notation inside the strings and the function
names are experimental and may change between versions; every such change is listed here
with how to migrate a song.

## Unreleased

The score that the compiler emits and the engine plays now uses the words of the song
language, and the engine loads that format only. A song changes only where it names a
renamed parameter in `.set()`.

### Added

- **AIFF samples.** `samples()` can load AIFF and AIFF-C files (integer PCM, `sowt` and
  float), decoded by Walzer itself, so they play in every browser and in `npm run render`.
- **The engine is on crates.io as [`walzer`](https://crates.io/crates/walzer).** The Rust
  package was called `music-engine`: depend on `walzer = "0.1"`, write `use walzer::…`
  instead of `use music_engine::…`, and link the C library as `-lwalzer`.

### Changed

- **The score speaks of buses and bars.** `buses` (was `orbits`), an event's `bus` (was
  `orbit`) and `duckbus` (was `duckorbit`); `bpm` and `bars` (were `cps` and `cycles`) and
  `beatsPerBar` (was `beatsPerCycle`). The engine refuses a score with the old names, so a
  score has to be compiled again with this version.
- **Parameters are named as the methods that set them.** In `.set()` and in the score:

  | Was          | Is     |
  | ------------ | ------ |
  | `clip`       | `gate` |
  | `cutoff`     | `lpf`  |
  | `resonance`  | `lpq`  |
  | `hcutoff`    | `hpf`  |
  | `hresonance` | `hpq`  |
  | `bandf`      | `bpf`  |
  | `bandq`      | `bpq`  |

  The methods (`.gate()`, `.lpf()`, `.lpq()`, …) are unchanged. The editor's help and the
  compiler's messages name these parameters too, so they now read "sets lpq".

- **`LiveUpdate.bar`.** The bar at which `player.update()` takes over (was `cycle`).
- **`npm run render` fails when notes would be missing.** A song with a sample that cannot
  be loaded used to render without its notes and exit with 0; now the render stops with an
  error that names the samples. `--fetch-samples` downloads on-demand samples (soundfonts,
  VCSL, `samples()` packs, and the sample maps that let a pack replace Walzer's sounds),
  and `--allow-missing` renders without them as before. MP3 (the soundfonts' zones) and Ogg
  Vorbis are decoded with Walzer's own decoder (`scripts/decode.wasm`, built from
  `native/decode` with nanomp3 and lewton), where the browser uses its own, so a render can
  differ slightly from the editor's. AAC, Opus and other formats still need the browser;
  the error names the format.

### Removed

- **Version 1 scores.** The Rust engine and its C ABI load version 2 only; another version
  fails with "Unsupported score version". The compiler emits version 2 only. With
  it go `Engine::new`, `Engine::with_samples` and the types `Program`, `Patch`, `Track`,
  `Event`, `Duck` and `Sweep`; the Firewheel node's config field is `score` (was `program`).

## 0.2.0

A new language for songs. Songs written for 0.1.0 need the changes under
[Migrating a song](#migrating-a-song-from-010).

`0.1.0` was unpublished from npm on 2026-12-08.

### Removed

- **The pattern engine.** The library that 0.1.0 evaluated songs with (queried patterns,
  with their combinators and around 300 functions and aliases) is gone, with its tests and
  recorded fixtures.
- **The compatibility target.** Walzer no longer aims to run code written for other
  live-coding environments, and such code does not run.
- **The paste path.** The editor and `evaluate()` no longer read the forms that pasted code
  used: `$:` and `name:` blocks, `setcps`/`setcpm`, `await`, `register`, `all`, a final
  `stack(...)`, and the calls that were ignored without an error (the visual, MIDI and
  input functions of other environments).
- **Functions that set things outside a song:** `soundAlias`, `aliasBank`, `setGainCurve`,
  `hush`, `setMaxPolyphony` and `ConvertError`.
- **The Labels style.** A song is a JavaScript module only. The **Labels / Module** switch of
  the editor and the functions `toModule`, `toLabels` and `codeStyle` are gone.
- **One-letter names.** `s()`, `.s()`, `n()`, `.n()` and the parameter names `s` and `n` in
  `.set()`.
- **Loop-length detection.** `bars` is 8 unless the song sets it.
- **Voicing dictionaries** (`dict()`, `offset()`). `.voicing()` takes the name of a voicing
  instead, and `.inversion()` moves a chord along its notes (see Added).

### Added

- **Parts.** `note()`, `sound()`, `degree()` and `chord()` start a part from a notation
  string; `stack()` joins parts. A part is plain data, and every method returns a new one.
- **A bar-based compiler.** Each part is expanded bar by bar into a list of notes, and every
  setting (a number, a notation string, a signal or a list) is read once per note, when the
  note starts. The Score v2 format and the Rust/WASM engine are unchanged.
- **Walzer's own notation reader** for the strings: sequences, `[ ]` groups, `< >` one per
  bar, `,` together, `|` random choice, `~` rests, `_` holds, `*` `/` `@` `!` `?`, `0..3`
  ranges, `a(3,8,2)` rhythms, `[a b c]%8` and `name:2` variants. Errors name the line and the
  character.
- **Signals** `sine`, `saw`, `tri`, `square`, `rand`, `perlin` and `curve([…])`, with
  `.range`, `.exp`, `.slow`, `.fast`, `.shift`, `.seed` and `.map`.
- **Notation builders** `seq`, `cat`, `stack`, `weight`, `rest` and `euclid`, for parts
  computed in code.
- **Methods with several arguments** in place of colon strings: `.adsr(attack, decay,
sustain, release)`, `.lpf(hz, resonance, envelope)`, `.delay(send, time, feedback)`,
  `.room(send, size)`.
- `song()` options `polyphony` and `each`.
- **Scale names as one word.** The scales are those of Tonal's dictionary
  (`@tonaljs/scale-type`, MIT), which is now an npm dependency. Besides
  `"C4:harmonic minor"`, `"C4:harmonicMinor"` is read too.
- **Full voicings.** `.voicing()` takes the notes of each chord from Tonal's voicing rules
  (`@tonaljs/voicing`, with `@tonaljs/voicing-dictionary` and `@tonaljs/voice-leading`,
  MIT, now npm dependencies). The default, `"full"`, puts the root at the bottom by itself
  (between `f2` and `e3`) and three voices or more over it, up to the anchor (`c5`): four
  notes also for a triad, an octave wide or more. Each chord takes the voicing nearest to the chord before, and
  the first chord of a loop follows the last. `.voicing("rootless")`,
  `.voicing("drop2")` and `.voicing("close")` name the other voicings; `"close"` is every
  note once, right under the anchor. `.inversion(steps)` moves a chord along its own
  notes.
- **Mistakes are errors.** A word where a setting takes a number (`.lpf("bright")`, the
  colon strings of 0.1.0) and an option `song()` does not have (`cpm`) stop the song with a
  message instead of being ignored. A note name, scale degree or chord that cannot be read
  names its line.
- This changelog.

### Migrating a song from 0.1.0

A song is a module that ends with `export default song(options, tracks)`.

| 0.1.0                                                                               | 0.2.0                                                                                                               |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `kick: s("bd*4")`, `$: s("bd*4")`                                                   | `const kick = sound("bd*4");` and `{ kick }` in `song()`                                                            |
| `setcpm(110 / 4)`, `setcps(x)`, `song({ cpm })`                                     | `song({ bpm: 110 }, …)`                                                                                             |
| `s("bd sd")`, `.s("sawtooth")`                                                      | `sound("bd sd")`, `.sound("sawtooth")`                                                                              |
| `n("0 2 4").scale("C4:minor")`                                                      | `degree("0 2 4").scale("C4:minor")`                                                                                 |
| `s("hh").n(3)`                                                                      | `sound("hh:3")` or `sound("hh").variant(3)`                                                                         |
| `.set({ s: "hh", n: 3 })`                                                           | `.set({ sound: "hh", variant: 3 })`                                                                                 |
| `.intensity(0.5)` on a track                                                        | group the track in `song()`: `{ kick, 0.5: { keys } }`                                                              |
| `_hats: …` (muted)                                                                  | leave the track out of `song()`                                                                                     |
| `all((x) => x.size(3))`                                                             | `song({ each: (track) => track.roomsize(3) }, …)`                                                                   |
| `setMaxPolyphony(8)`                                                                | `song({ polyphony: 8 }, …)`                                                                                         |
| `soundAlias(…)`, `aliasBank(…)`, `setGainCurve(…)`, `hush()`                        | no counterpart: name the sound itself; set levels with `.gain()` and `song({ master })`                             |
| `.adsr(".01:.2:.5:.3")`, `.delay(".3:.25:.5")`                                      | `.adsr(0.01, 0.2, 0.5, 0.3)`, `.delay(0.3, 0.25, 0.5)`                                                              |
| `.clip(x)`, `.legato(x)`                                                            | `.gate(x)`                                                                                                          |
| `.orbit(2)`                                                                         | `.bus(2)`                                                                                                           |
| `.size(3)`, `.delayfb(x)`, `.cutoff(x)`                                             | `.roomsize(3)`, `.delayfeedback(x)`, `.lpf(x)`                                                                      |
| `.swingBy(x, n)`                                                                    | `.swing(x, n)`                                                                                                      |
| `.degradeBy(0.3)`                                                                   | `.prob(0.7)`                                                                                                        |
| `.euclid(3, 8)`                                                                     | `"x(3,8)"` in the string, or `.struct(euclid(3, 8))`                                                                |
| `n("0 1 2 3").chord(changes).voicing()`                                             | `chord(changes).voicing().arp("0 1 2 3")`                                                                           |
| `chord("C^7")`                                                                      | `chord("Cmaj7")`                                                                                                    |
| `.jux(fn)`, `.echo(…)`, `.chop(…)`, `.slice(…)`, `arrange(…)` and other combinators | no counterpart: write the notes out, `stack()` parts, or use `.every()`, `.off()`, `.superimpose()` and `.during()` |
| `{a b c}%4`, `{a b, c d e}`                                                         | `[a b c]%4`; write the layers as separate parts                                                                     |
| `a . b c` (a dot between groups)                                                    | `[a] [b c]`; a lone `.` is a rest                                                                                   |
| single-quoted strings as plain text                                                 | every string given to a part is notation, whatever its quotes                                                       |
| a song without `bars` (length detected)                                             | `bars: 8` unless set                                                                                                |

Two behaviours to check after migrating:

- A setting written as a string, such as `.gain("0.9 0.5")`, is read when each note starts
  and always counts song bars; `.fast()` and `.slow()` on the part do not change it.
- `a(3,8,2)` starts the rhythm two steps later.

[docs/API.md](docs/API.md) is the reference for the whole language.
