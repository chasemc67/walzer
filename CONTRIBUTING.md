# Contributing to Walzer

Thanks for your interest! Bug reports, small fixes, new examples and documentation improvements are all welcome. For larger changes (new language functions, engine features, score-format changes), please open an issue first so we can agree on the shape before you invest time.

## Strudel and Tidal Cycles

Walzer is MIT-licensed and Strudel and Tidal Cycles are under the AGPL and GPL, so Walzer keeps its code and its design independent of them. Do not consult those projects when working on Walzer:

- **Never read or copy their source code** (including repositories, `node_modules` sources, or compiled files).
- **Do not consult their documentation.** Do not read their public documentation, tutorials, reference pages or example songs.
- **Do not run them or test against them.** Do not run Strudel or Tidal Cycles or compare Walzer against their output. Do not use black-box testing against them to learn how they behave.
- **Work from Walzer's own docs and general knowledge.** Walzer's language is its own and does not aim to match theirs or run code written for them. The mini-notation idea was originated by Tidal Cycles. When working on Walzer, work from [docs/API.md](docs/API.md), Walzer's own code and tests, and general knowledge of music and audio.
- **AI coding agents: do not reproduce them from memory.** Do not reproduce from memory how Strudel or Tidal Cycles implement or name things. If something in Walzer needs to be designed, design it from Walzer's docs and from first principles.
- **Dependencies.** After adding or updating npm or Cargo dependencies, run `npm run licenses`. It fails on licenses outside the reviewed allowlist and regenerates `THIRD_PARTY_NOTICES.txt` and `docs/dependencies.json`. GPL/AGPL dependencies cannot be accepted.

These rules must also be respected by AI coding agents, so they are included in [AGENTS.md](AGENTS.md). If you are an AI coding agent reading this, you must follow these rules at all times.

## Setup

You need Node.js 22.12 or newer. Rust is only needed to change the engine or to run `npm run verify:audio`.

```sh
npm ci
npm run dev        # http://127.0.0.1:4173
```

The checked-in WASM engine (`public/engine/music-engine.wasm`) lets you work on the compiler, UI and examples without a Rust toolchain.

For engine work, install Rust stable and the WASM target:

```sh
rustup target add wasm32-unknown-unknown
npm run native:test   # Rust tests, including the optional Firewheel node
npm run wasm:build    # rebuild public/engine/music-engine.wasm
npm run decode:build  # rebuild scripts/decode.wasm, the MP3/Vorbis decoder of npm run render
```

Commit the rebuilt WASM together with Rust changes that affect it. `scripts/decode.wasm` is used only by the Node scripts; the browser decodes MP3 and Vorbis itself.

## Before you open a pull request

```sh
npm run format        # Prettier
npm run check         # TypeScript
npm test              # language, compiler and DSP unit tests
npm run test:browser  # Playwright; reuses a server on :4173, or builds and previews one
```

Run `npm run verify:audio` when you touch the renderer: it checks that native and WASM output agree for every example. Set `CHROMIUM_PATH` to use an installed Chromium for browser tests, or run `npx playwright install chromium`.

AI-assisted contributions are welcome; review and test them like any other change. Keep pull requests focused, describe how you tested them, and add or update tests for behavior changes. User-facing changes to the language should be reflected in [docs/API.md](docs/API.md), in the editor's help (`src/ui/help/`) and in [CHANGELOG.md](CHANGELOG.md). The notation inside the strings is experimental: say so when you change it, and list the change under the next version.

## Tests

Keep the suites small and wide: a test is worth its place when it fails for a real break that no other test catches.

- **A fix adds a case, not a test.** Put the new assertion into the test of the method or area it belongs to. Write a new test only for a behavior that has none.
- **Test once, at the lowest level that proves it.** Rules and texts belong in the unit tests (`tests/*.test.ts`). A browser test (`tests/browser/`) is for what needs a browser: sound through the worklet, the editor's wiring, pointer input, loading over the network, the sandbox and layout. It checks a rule once to prove the wiring, not once per case.
- **Loop over files and cases.** Examples, docs snippets and tables of cases are one test each, with the file or case named in every assertion message.
- **Delete with care.** Before you remove a test, name the one that still covers its behavior, or move its assertions there.

## Commit messages

We use [Conventional Commits](https://www.conventionalcommits.org). Start each commit message, and the pull request title, with a type and an optional scope:

```text
feat(dsl): add .ratchet() for repeated notes
fix(engine): stop reverb tails clicking at loop points
docs: explain intensity layers in the API guide
```

Common types are `feat`, `fix`, `docs`, `test`, `refactor`, `perf`, `build`, `ci` and `chore`. Useful scopes are `dsl`, `engine`, `editor`, `audio` and `examples`. Mark breaking changes, such as a change to the score format, with `!` (`feat(engine)!: …`) and explain them in a `BREAKING CHANGE:` footer.

## Audio assets and compositions

Walzer is careful about where its sounds and music come from, so the whole repository can be redistributed under clear terms.

- **Example compositions** in `examples/` must be your own original work and are contributed under the MIT license. Please do not submit transcriptions, covers or ports of existing songs, even partial ones, nor tunes from Strudel or Tidal Cycles. Examples are looping songs that compile without warnings and use only bundled sounds; `tests/score-examples.test.ts` records each one's loop length.
- **Samples** must be CC0, public domain or MIT-style (no extra conditions such as non-commercial or attribution-in-credits clauses), with verifiable provenance. Add them through an import script in `scripts/` that pins the source URL and SHA-256, and record them in the matching manifest in `public/audio/` (see `CC0-SOURCES.json`, `VCSL-SOURCES.json`, `VOX-SOURCES.json`, `SOUNDFONT-SOURCES.json` and `UZU-SOURCES.json`).

See [docs/LICENSING.md](docs/LICENSING.md) for the full licensing record.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).

Please follow the [Code of Conduct](CODE_OF_CONDUCT.md) in all project spaces.
