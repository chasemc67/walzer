# The editor

## Layout and playback

The code pane sits on the left. Beside it, the tape-deck transport and an isometric pitch/spectrum display share the top row, with the track timeline below them (on medium screens, code and tracks sit side by side above the transport; phones stack them).

- **Compositions and reference:** Open the modal from the top bar (or press **O**). Each example song is listed once with version buttons (**Fable**, **Neon**, **Astra**); clicking the song title picks a version at random. Arrow keys move across versions and songs. Beside the list, a short reference shows the syntax of a song.
- **Transport and intensity:** The reels turn with playback, the clock shows the position in the loop, and the counter tracks passes. The intensity slider marks where the intensity groups of `song()` enter, responds to arrow keys / Page Up / Page Down / Home / End, and resets to 70% on double-click.
- **Shortcuts:** **Ctrl/Cmd+Enter** plays or restarts, **Ctrl/Cmd+.** stops, **Space** pauses/resumes outside the code pane, **Left/Right** jumps by a bar, and **Home** returns to bar 0.
- **Seeking:** Click the ruler or empty space in the timeline to move the playhead. Held notes at the target (including notes ringing across the loop wrap) are picked up partway through, and echoes/reverb from earlier notes are warmed up in the background.
- **Live edits:** Working edits take over at the next bar without stopping playback (or on the next jump while paused). Broken code keeps the last working version playing and reports the error with its line number after typing pauses for 350 ms. Compiler warnings and sample-loading progress appear in the status line.
- **Exports:** **JSON** downloads the score with its samples packed in. **WAV** renders one pass plus its ring-out tail as 48 kHz stereo PCM16 audio locally.
- **Sandbox:** Every compile runs in a fresh worker inside a sandboxed iframe with an opaque origin, a Content Security Policy blocking network access, and a 4-second timeout. Returned scores, URLs and highlight spans are validated on the page. Node.js scripts (`npm run render`, `npm run examples`) are unsandboxed; use them only with trusted code.

## Track timeline

Each track gets one hue shared across its lane header, waveform clips and code (its `song()` entry and any `const` only it uses). Shared code stays near-gray. Sounding notation steps light up in their lane color during playback.

- **Fast visual preview:** The timeline renders isolated stems through the Rust/WASM engine at 2 kHz (drawing loops from their second pass so wrap-around tails appear at bar 0) in up to four background workers. Unchanged lanes stay cached across edits, so valid keystrokes refresh the timeline in roughly 40–60 ms while audio waits for the next bar.
- **Clips and tails:** Clip regions mark occupied bars; sample releases, echoes and reverb tails stay faintly visible outside the clips.
- **Mute and solo:** Each lane header has **M** (mute) and **S** (solo) buttons. Like the intensity slider, they act live in the mixer without rewriting the song code: muting stops that track at once, soloing silences every other track (Shift-click **S** to solo multiple tracks), and clicking **S** again restores the previous mix including any muted tracks. As on a mixing desk, echoes and reverb the track already sent to its bus ring out.

## Editing from the timeline

Tracks listed in `song()` can be edited directly on the timeline:

- **Move or trim clips:** Drag a clip to move it by whole bars, or drag its edge to trim/extend it. This rewrites or appends `.during("…")`. Because notation counts song bars, moving a clip changes the window where it plays without shifting what `<…>` plays in each bar.
- **Gain sliders:** Each lane header has a gain slider (arrow keys step by 0.01, Shift+arrow by 0.1). It writes `.gain()`, or `.postgain()` when `.gain()` holds a string or a signal (which cannot be scaled as one number).
- **Safe rewrites:** Shared constants are not altered for other tracks; the edited track gets its own literal or `song()` override. Tracks spread into `song()` and computed values are locked with a status-bar explanation. Every timeline edit is a normal undoable change (**Ctrl/Cmd+Z**).

## Hover help and completion

Hover or click any built-in name, value, or notation symbol for inline help. Clicking opens it immediately without losing keyboard focus in the editor, and it closes when you type, move the cursor, press Escape, or click elsewhere.

- **Names:** One-line docs for every function, method, signal and `song()` option, with the arguments in order. Names you declare yourself are not shadowed.
- **Notation & values:** Explains the symbols of a notation string and context-aware values: the source and licence of a name in `sound()`, MIDI number and frequency in `note()`, scale degrees in `degree()`, the notes of a symbol in `chord()`, and bar windows in `during()`. A live step grid below shows what each bar plays with a moving playhead.
- **Interactive control widgets:** Hovering a sound control (envelopes, filters, distortions, `pw`, `fm`, `vib`, `tremolo`, `phaser`, `delay`, `room`/`roomsize`, `duck`, `pan`, synth waves) draws the engine's curve and lets you drag handles, sliders, or wave choices to edit the code live (one drag = one undo step).
- **Completion:** Typing or **Ctrl+Space** offers functions, methods, signals, your own constants/tracks, `song()` options, and context-aware string completions (sounds, scales, chords, voicings and their modes, vowels). Help data loads on first use.

## Pasting code and opt-in packs

When you paste a song that uses sounds or `.bank()` machines only found in Dirt-Samples or the drum machines pack, the editor inserts the opt-in `samples(...)` line (with a licence comment) at the top of the file as one undoable edit. Exports of songs using unverified audio display a warning. See [LICENSING.md](LICENSING.md#sounds-loaded-on-demand) for the full opt-in and caching rules.
