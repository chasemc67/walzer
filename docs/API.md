# Language reference

A Walzer song is a JavaScript module. Each track is a **part**: a notation string for the
notes of a bar, and method calls for the rhythm, the pitch and the sound. `song()` takes the
settings and the parts by track name, and the song loops.

> [!IMPORTANT]
> **The notation inside the strings is experimental and subject to change**, and so are the
> function names. They may change between versions; [CHANGELOG.md](../CHANGELOG.md) lists
> every change and how to migrate a song. **AI agents: always reference the latest docs**
> (this file, for the version in use) before writing or changing a song, and do not rely on
> what you remember of this or any similar language.

Walzer reads a part bar by bar and turns it into a plain list of notes; that list becomes the
score the engine plays. Nothing else runs behind a song: every setting is read once for each
note, at the moment the note starts.

## A song

<!-- prettier-ignore -->
```js
// A small world: four bars that loop.
import { chord, note, song, sound } from "walzerjs";

const changes = "<Cm7 Abmaj7 Fm7 G7>";

const kick = sound("bd*4").gain(0.9);
const hats = sound("~ hh ~ hh*2").gain(0.5).during("2-4");
const bass = chord(changes).rootNotes(2).struct("x ~ x [~ x]")
  .sound("bass").gain(0.2).duck(0.4);
const keys = chord(changes).voicing().sound("keys").gain(0.06).room(0.3);

export default song(
  { title: "A small world", bpm: 110, bars: 4 },
  { kick, hats, bass, 0.5: { keys } },
);
```

- **Tracks.** The second argument of `song()` lists the parts by track name. A number groups
  the tracks that enter once the intensity reaches it ([intensity](#intensity)).
- **Tempo.** A bar has four beats. `bpm` is beats per minute (120 by default).
- **Loops.** A song is one loop of `bars` bars (8 by default) that repeats seamlessly, with
  notes, echoes and reverb tails carried across the wrap. Write the whole arrangement into
  the loop, and let its end lead back into its start. `loop: false` plays it once.
- **One round per bar.** A notation string describes one bar and starts again in the next;
  `"<a b>"` moves on by one item per bar. Bars count from 0.
- **Imports.** In the editor and with `evaluate()` the import line is optional: every name
  of the language is in scope. Only `walzerjs` can be imported there.

The examples in [`examples/`](../examples/) are complete songs.

## Notation

Experimental and subject to change (see the note at the top).

| Syntax        | Meaning                                                                    | Example                      |
| ------------- | -------------------------------------------------------------------------- | ---------------------------- |
| `a b c`       | steps share the bar (or the group around them) evenly                      | `sound("bd sd bd sd")`       |
| `~`, `-`, `.` | a rest                                                                     | `sound("bd ~ sd ~")`         |
| `[a b]`       | a group that takes one step                                                | `sound("bd [sd sd]")`        |
| `<a b>`       | one item per bar, in turn                                                  | `note("<c3 g2>")`            |
| `[a, b]`      | at the same time                                                           | `note("[c3, e3, g3]")`       |
| `[a\|b]`      | one of them, picked at random each bar                                     | `sound("[bd\|cp] sd")`       |
| `a _ _`       | `_` holds the step before it                                               | `note("c4 _ _ e4")`          |
| `a*2`, `a/2`  | twice inside its step; stretched over two rounds                           | `sound("hh*8")`, `"[a b]/2"` |
| `a@3`         | three times as long as its neighbours                                      | `note("c4@3 e4")`            |
| `a!3`         | the same step three times                                                  | `sound("bd!3 sd")`           |
| `a?`, `a?.2`  | left out at random: half the time, or with this chance                     | `sound("hh*16?.1")`          |
| `0..3`        | the steps 0 1 2 3                                                          | `degree("0..7")`             |
| `a(3,8)`      | 3 hits spread as evenly as possible over 8 steps; `(3,8,2)` starts 2 later | `sound("rim(5,16)")`         |
| `[a b c]%8`   | 8 steps a bar taken from the group, carrying on where the last bar stopped | `degree("[0 2 4]%8")`        |
| `name:2`      | variant 2 of a sound that has several files                                | `sound("bd:2 sd:1")`         |

- Brackets nest. A string holds one sequence; write the same thing with brackets when in
  doubt (`"[a b] [c d]"`).
- The numbers of a rhythm may change by bar: `"bd(<3 5>,8)"`. So may a `*` or `/` factor
  written as a group around the step: `"<hh*4 hh*8>"`.
- Note names are a letter with optional `#` or `b` and an octave: `c4` (middle C), `f#2`,
  `eb3`. Without an octave a note is in octave 3. Numbers are MIDI numbers (`60` is `c4`).
- Random choices (`?`, `|`) are fixed by the song's `seed`: the same song always plays the
  same.
- A mistake is reported with its line and the character it is about:
  `Line 4: "]" is missing.`

Hover a string in the editor to see what each bar plays.

## Parts

Four functions start a part from notation, and `stack()` joins parts:

| Function                  | Does                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------ |
| `note("c3 e3 [g3 c4]")`   | pitches by name or MIDI number; `.sound()` names what plays them                     |
| `sound("kick ~ snare ~")` | sounds by name: drums and other samples that need no pitch                           |
| `degree("0 2 4")`         | scale degrees, 0 the root; `.scale("C4:minor")` names the scale (default `C4:major`) |
| `chord("<Dm7 G7 Cmaj7>")` | chord symbols, in root position; `.voicing()` spreads them into a full voicing       |
| `stack(a, b, …)`          | several parts as one track                                                           |

A part is never changed: every method returns a new one, so a part can be kept in a constant
and used for several tracks. A note without `.sound()` plays a triangle wave. A method on a
`stack()` applies to each of its parts by itself: `.arp()` and `.struct()` read the notes of
one part, so write the notes of a chord in one string (`note("[c4, e4, g4]")`) to arpeggiate
them.

### Time

| Method                   | Does                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------ |
| `.fast(times)`           | fits `times` rounds of the notation into a bar                                                   |
| `.slow(times)`           | stretches one round over `times` bars                                                            |
| `.late(bars)`            | moves every note later; `.early(bars)` earlier. In a loop the notes wrap around                  |
| `.nudge(seconds)`        | moves each note by seconds: `.nudge(rand.range(0, 0.01))` loosens the timing                     |
| `.swing(amount, slices)` | cuts the bar into `slices` (4) and delays the second half of each by `amount` (0–1) of that half |
| `.during("0-8 16-24")`   | plays only in these bars (from 0, the end not included; fractions work)                          |

### Rhythm

| Method                    | Does                                                                      |
| ------------------------- | ------------------------------------------------------------------------- |
| `.struct("x ~ x x")`      | takes the rhythm from the string: each `x` plays what the part holds then |
| `.arp("0 2 1")`           | plays the notes that sound together one after the other, picked by number |
| `.mask("1 0 1 1")`        | keeps the notes that start where the string holds `1` (or `x`)            |
| `.ply(times)`             | repeats every note `times` times within its own length                    |
| `.rev()`                  | plays every bar backwards                                                 |
| `.prob(chance)`           | keeps each note with this chance (0 to 1)                                 |
| `.every(bars, part => …)` | in every `bars`-th bar, plays the changed part instead                    |
| `.off(bars, part => …)`   | adds a copy, `bars` later and changed by the function                     |
| `.superimpose(part => …)` | adds a changed copy on top                                                |

`.struct()`, `.arp()`, `.mask()`, `.ply()` and `.rev()` apply in the order written.
`.every()` counts the bars of the song: a note belongs to the bar it ends up in, also after
`.late()` or `.off()` moved it there.

### Pitch and chords

| Method                  | Does                                                                                                                                                      |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.add(amount)`          | adds to the written values: semitones for `note()` and `chord()`, degrees for `degree()`                                                                  |
| `.transpose(semitones)` | moves the finished pitch by semitones                                                                                                                     |
| `.scale("C4:minor")`    | the scale `degree()` counts in: a root with its octave, a colon, the scale's name                                                                         |
| `.note("d2")`           | sets the pitch of a part made with `sound()`, or replaces the notes written                                                                               |
| `.voicing("full")`      | voices the chords of `chord()` under an anchor note (`c5`), each near the chord before; `"full"` is the default, also without a name (**Voicings** below) |
| `.anchor("c5")`         | the note a voicing stays next to; `"<b4 d5>"` gives one per bar                                                                                           |
| `.mode("below")`        | where a voicing sits: its top `"below"` the anchor, its bottom `"above"` it, or its `"root"` there                                                        |
| `.inversion(steps)`     | moves each chord up along its own notes: `1` turns c e g into e g c, `-1` into g c e; `"<0 1>"` gives one per bar                                         |
| `.rootNotes(octave)`    | only the bass note of each chord, in this octave (2 by default)                                                                                           |

Degrees go on above and below the octave (`7` is the octave of a seven-note scale, `-1` the
note under the root).

**Scales.** The names are those of [Tonal](https://github.com/tonaljs/tonal)'s scale
dictionary (110 scales, MIT). A name may hold spaces, as in `.scale("A3:harmonic minor")`,
and can also be written as one word (`harmonicMinor`, `minorPentatonic`, `wholeTone`):

`major pentatonic`, `major`, `minor`, `major blues`, `minor blues`, `melodic minor`, `harmonic minor`, `bebop`, `diminished`, `dorian`, `lydian`, `mixolydian`, `phrygian`, `locrian`, `ionian pentatonic`, `mixolydian pentatonic`, `ritusen`, `egyptian`, `neapolitan major pentatonic`, `vietnamese 1`, `pelog`, `kumoijoshi`, `hirajoshi`, `iwato`, `in-sen`, `lydian pentatonic`, `malkos raga`, `locrian pentatonic`, `minor pentatonic`, `minor six pentatonic`, `flat three pentatonic`, `flat six pentatonic`, `scriabin`, `whole tone pentatonic`, `lydian #5p pentatonic`, `lydian dominant pentatonic`, `minor #7m pentatonic`, `super locrian pentatonic`, `minor hexatonic`, `augmented`, `piongio`, `prometheus neapolitan`, `prometheus`, `mystery #1`, `six tone symmetric`, `whole tone`, `messiaen's mode #5`, `locrian major`, `double harmonic lydian`, `altered`, `locrian #2`, `mixolydian b6`, `lydian dominant`, `lydian augmented`, `dorian b2`, `ultralocrian`, `locrian 6`, `augmented heptatonic`, `dorian #4`, `lydian diminished`, `leading whole tone`, `lydian minor`, `phrygian dominant`, `neapolitan minor`, `neapolitan major`, `harmonic major`, `double harmonic major`, `hungarian minor`, `hungarian major`, `oriental`, `flamenco`, `todi raga`, `persian`, `enigmatic`, `major augmented`, `lydian #9`, `dorian b5`, `phrygian b4`, `mixolydian b2`, `lydian augmented #2`, `locrian bb7`, `lydian augmented dominant`, `locrian #2 b4`, `altered bb3`, `lydian #6`, `mixolydian augmented`, `aeolian #4`, `locrian dominant`, `ionian #2`, `ultralocrian bb3`, `lydian #2 #6`, `ultraphrygian`, `ionian augmented #2`, `locrian bb3 bb7`, `messiaen's mode #4`, `purvi raga`, `spanish heptatonic`, `bebop minor`, `bebop major`, `bebop locrian`, `minor bebop`, `ichikosucho`, `minor six diminished`, `half-whole diminished`, `kafi raga`, `messiaen's mode #6`, `composite blues`, `messiaen's mode #3`, `messiaen's mode #7`, `chromatic`.

Other names for the same scales: `pentatonic` (`major pentatonic`), `ionian` (`major`), `aeolian` (`minor`), `blues` (`minor blues`), `whole-half diminished` (`diminished`), `dominant` (`mixolydian`), `indian` (`mixolydian pentatonic`), `chinese` (`lydian pentatonic`), `minor seven flat five pentatonic` (`locrian pentatonic`), `vietnamese 2` (`minor pentatonic`), `kumoi` (`flat three pentatonic`), `messiaen's mode #1` (`whole tone`), `arabian` (`locrian major`), `super locrian` (`altered`), `diminished whole tone` (`altered`), `pomeroy` (`altered`), `half-diminished` (`locrian #2`), `aeolian b5` (`locrian #2`), `melodic minor fifth mode` (`mixolydian b6`), `hindu` (`mixolydian b6`), `lydian b7` (`lydian dominant`), `overtone` (`lydian dominant`), `phrygian #6` (`dorian b2`), `melodic minor second mode` (`dorian b2`), `superlocrian bb7` (`ultralocrian`), `superlocrian diminished` (`ultralocrian`), `locrian natural 6` (`locrian 6`), `locrian sharp 6` (`locrian 6`), `ukrainian dorian` (`dorian #4`), `romanian minor` (`dorian #4`), `altered dorian` (`dorian #4`), `lydian b3` (`lydian diminished`), `lydian augmented #6` (`leading whole tone`), `spanish` (`phrygian dominant`), `phrygian major` (`phrygian dominant`), `freygish` (`phrygian dominant`), `spanish gypsy` (`phrygian dominant`), `balinese` (`neapolitan minor`), `gypsy` (`double harmonic major`), `byzantine` (`double harmonic major`), `gypsy major` (`double harmonic major`), `major #5` (`major augmented`), `ionian augmented` (`major augmented`), `ionian #5` (`major augmented`), `mixolydian b9` (`mixolydian b2`), `lydian #2 #5` (`lydian augmented #2`), `lydian #5 b7` (`lydian augmented dominant`), `mixolydian #4 #5` (`lydian augmented dominant`), `half-diminished b4` (`locrian #2 b4`), `semilocrian b4` (`locrian #2 b4`), `superlocrian bb3` (`altered bb3`), `mixolydian #5` (`mixolydian augmented`), `locrian natural 3` (`locrian dominant`), `major #2` (`ionian #2`), `superlocrian bb3 bb7` (`ultralocrian bb3`), `phrygian b4 bb7` (`ultraphrygian`), `ionian #2 #5` (`ionian augmented #2`), `dominant diminished` (`half-whole diminished`), `messiaen's mode #2` (`half-whole diminished`).

Chord symbols are a root and a quality, with an optional bass note after a slash (`D/F#`):
`C`, `Cm`, `C5`, `C6`, `Cm6`, `C69`, `C7`, `Cmaj7`, `Cm7`, `CmM7`, `Cdim`, `Cdim7`, `Cm7b5`,
`Caug`, `Csus2`, `Csus4`, `C7sus4`, `Cadd9`, `Cmadd9`, `C9`, `Cmaj9`, `Cm9`, `C11`, `Cm11`,
`C13`, `C7b9`, `C7#9`, `C7#11` and `C7b13`. `C3:m7` gives the root its octave. Without
`.voicing()` a chord sounds in root position from octave 3, a slash bass below it.

**Voicings.** `.voicing()` spreads the notes of each chord by the voicing rules of
[Tonal](https://github.com/tonaljs/tonal) (`@tonaljs/voicing`, MIT), so a chord part sounds
full. `.voicing("rootless")` names another voicing:

| Name         | The notes                                                                                                                                                                 | `"<Dm7 G7 Cmaj7>"`                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `"full"`     | the root at the bottom by itself (between `f2` and `e3` under the default anchor), and three voices over it (one more for each note a chord has beyond four). The default | d3 c4 f4 a4, g2 b3 d4 f4, c3 b3 e4 g4 |
| `"rootless"` | four voices without the root, with the ninth or thirteenth that suits the chord, as a pianist plays over a bass                                                           | f3 a3 c4 e4, f3 a3 b3 e4, e3 g3 b3 d4 |
| `"drop2"`    | four voices in close position with the second from the top an octave lower                                                                                                | d3 a3 c4 f4, d3 g3 b3 f4, c3 g3 b3 e4 |
| `"close"`    | every note of the chord once, right under the anchor                                                                                                                      | d4 f4 a4 c5, d4 f4 g4 b4, e4 g4 b4 c5 |

- **Where.** The notes lie between the anchor (`c5` unless `.anchor()` names another note)
  and two octaves under it, but not under `c3`, where chords turn to mud; only the root of
  a `"full"` voicing goes lower, down to `f2`, so the chord is wide on every root. An anchor below
  `c4` leaves the octave under it. `.mode("above")` turns this round: from the anchor up
  to two octaves over it, but not over `c6`. `.mode("root")` plays root position from the
  anchor up, whatever the voicing.
- **Movement.** Each chord takes the voicing nearest to the chord before it, so the voices
  move by small steps. In a looping song the first chord follows the last. `"close"` does
  not look back: it always sits right at its anchor.
- **Which notes.** `"full"`, `"drop2"` and `"close"` play only the notes the symbol names,
  a triad with one of them doubled. `"rootless"` adds a ninth or a thirteenth to a seventh
  chord: write `G7b9` or `G7b13` where the plain ones do not suit the key. A triad has no
  rootless voicing and keeps its own notes. A slash bass (`D/F#`) is left to the bass part
  (`.rootNotes()`), so every part can share one progression.
- A chord that has no voicing of the name asked for, or none in the range, is voiced
  `"full"`, and failing that `"close"`.
- `.inversion(steps)` moves a chord afterwards, voiced or in root position: every voice
  goes `steps` notes of the chord up, or down for a negative number.

Which notes a voicing picks may change between versions, like the notation.

Write the progression once, as a string, and give it to every part:

<!-- prettier-ignore -->
```js
import { chord, song } from "walzerjs";

const changes = "<Dm7 G7 Cmaj7 Am7>";

const keys = chord(changes).voicing().struct("x@3 x@3 x@2").sound("keys").gain(0.06);
const bass = chord(changes).rootNotes(2).struct("x ~ ~ x ~ x ~ x").sound("bass").gain(0.15);
const arp = chord(changes).voicing().anchor("e5").arp("0 1 2 3 2 1 2 3")
  .sound("pluck").gain(0.05);

export default song({ bpm: 84, bars: 4 }, { keys, bass, arp });
```

### Dynamics

| Method                       | Does                                                                       |
| ---------------------------- | -------------------------------------------------------------------------- |
| `.accent(factor)`            | scales each note's velocity: `.accent("1 .6 .8 .6")`                       |
| `.humanize(amount)`          | varies each note's velocity at random, by up to `amount` (0 to 1) below it |
| `.duck(amount, release, by)` | dips the part whenever the kick plays ([ducking](#ducking))                |
| `.set({ name: value })`      | sets score parameters by name ([sound methods](#sound-methods))            |

## Values that change

Every setting takes a number, a notation string, a signal or (for a few) a list of numbers.
It is read when a note starts, and it always counts song bars, whatever `.fast()` and
`.slow()` do to the notes. "When a note starts" is its place in the rhythm of the part:
`.late()`, `.early()`, `.swing()` and `.nudge()` move the note afterwards and do not change
what it reads, and `.anchor()` is read where its chord starts. Notes that start together
read the same value, also from `rand` and `.prob()`: a chord stays or goes as a whole.

| Written as                            | The note gets                                               |
| ------------------------------------- | ----------------------------------------------------------- |
| `.gain(0.5)`                          | 0.5                                                         |
| `.gain("0.9 0.5")`                    | what the string holds when the note starts: one round a bar |
| `.room("<0 0.4>")`                    | 0 in even bars, 0.4 in odd ones                             |
| `.lpf(sine.slow(8).range(400, 2000))` | the signal's value at that moment                           |
| `.partials([1, 0.5, 0.25])`           | the list, for the settings that take one                    |

**Signals** move between 0 and 1, one round per bar:

| Signal       | Shape                                                               |
| ------------ | ------------------------------------------------------------------- |
| `sine`       | a sine wave, starting in the middle and rising                      |
| `saw`        | rises from 0 to 1, then starts again                                |
| `tri`        | rises over half a bar and falls back over the other half            |
| `square`     | 0 for the first half of a bar, 1 for the second                     |
| `rand`       | a new random number wherever a note starts, fixed by the `seed`     |
| `perlin`     | smooth random movement: a new level every bar, eased between them   |
| `curve([…])` | moves smoothly through the given values, one per bar; the ends hold |

| Signal method       | Does                                                              |
| ------------------- | ----------------------------------------------------------------- |
| `.range(low, high)` | scales 0…1 to low…high                                            |
| `.exp(low, high)`   | the same in equal ratios, as pitch and cutoff are heard           |
| `.slow(bars)`       | one round takes this many bars; `.fast(times)` that many a bar    |
| `.shift(bars)`      | starts this many bars later                                       |
| `.seed(key)`        | another stream of a random signal: `rand.seed(1)`, `rand.seed(2)` |
| `.map(value => …)`  | changes every value with a function                               |

<!-- prettier-ignore -->
```js
import { curve, note, perlin, rand, saw, song, sound } from "walzerjs";

// The filter opens over the eight bars; every hat sits somewhere else.
const bass = note("c2*8").sound("sawtooth").lpf(curve([300, 600, 2400]).slow(4)).gain(0.2);
const hats = sound("hh*16").pan(rand.range(0.3, 0.7)).gain(perlin.range(0.2, 0.5));
const rise = sound("white*16").hpf(saw.exp(400, 8000)).gain(0.05).during("7-8");

export default song({ bars: 8 }, { bass, hats, rise });
```

## Notation in code

The builders write notation from JavaScript values, so a part can be computed. Each returns
exactly the string it stands for and is accepted wherever a notation string is:

| Builder                     | Is                                      |
| --------------------------- | --------------------------------------- |
| `seq(a, b, …)`              | `"[a b …]"`: the items share the bar    |
| `cat(a, b, …)`              | `"<a b …>"`: one item per bar           |
| `stack(a, b, …)`            | `"[a, b, …]"`: the items together       |
| `weight(item, n)`           | `"a@n"`; also `.weight(n)` on a builder |
| `rest`                      | `"~"`, written without parentheses      |
| `euclid(hits, steps, turn)` | `"x ~ ~ x ~ ~ x ~"` for `euclid(3, 8)`  |

Items are numbers, strings, arrays (a sequence), `rest` or other builders. A builder has
`.fast(times)`, `.slow(times)` and `.weight(n)`:
`note(cat(...roots.map((root) => seq(root, root + 7).fast(2))))`.

## Sound methods

Sound methods set how each note sounds. A method with several arguments sets several
parameters in order (`.adsr(0.01, 0.2, 0.5, 0.3)`, `.lpf(800, 4)`); an argument left out is
not set. Hover any method in the editor for its range and what it does, and drag the curve it
shows.

| Group            | Methods                                                                                                                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source           | `.sound("sawtooth")`, `.variant(number)`, `.bank("name")`, `.unison(voices)`, `.detune(semitones)`, `.spread(amount)`, `.noise(amount)`                                                  |
| Waves            | `.pw(width, rate, sweep)`, `.pwrate(hz)`, `.pwsweep(depth)`, `.partials([…])`, `.phases([…])`                                                                                            |
| Level            | `.gain(level)` (default 0.8), `.velocity(amount)`, `.postgain(level)`, `.gate(factor)` (the note's length as a part of its step)                                                         |
| Envelope         | `.adsr(attack, decay, sustain, release)`, `.attack(seconds)`, `.decay(seconds)`, `.sustain(level)`, `.release(seconds)`, `.hold(seconds)`, `.transient(amount)`                          |
| Pitch            | `.speed(ratio)`, `.accelerate(amount)`, `.vib(hz, depth)`, `.vibmod(semitones)`, `.penv(semitones)`, `.pattack`, `.pdecay`, `.psustain`, `.prelease`, `.pcurve`, `.panchor`              |
| FM               | `.fm(amount, ratio)`, `.fmh(ratio)`, `.fmattack`, `.fmdecay`, `.fmsustain`, `.fmrelease`, `.fmenv("exp")`, `.fmwave("sine")`                                                             |
| Low-pass         | `.lpf(hz, resonance, envelope)`, `.lpq(resonance)`, `.lpenv(octaves)`, `.lpattack`, `.lpdecay`, `.lpsustain`, `.lprelease`, `.lprate(hz)`, `.lpsync(rounds)`, `.lpdepth(depth)`          |
| High-pass        | `.hpf(hz, resonance, envelope)`, `.hpq(resonance)`, `.hpenv(octaves)`, `.hpattack`, `.hpdecay`, `.hpsustain`, `.hprelease`                                                               |
| Band-pass        | `.bpf(hz, narrowness, envelope)`, `.bpq(narrowness)`, `.bpenv(octaves)`, `.bpattack`, `.bpdecay`, `.bpsustain`, `.bprelease`                                                             |
| Filter character | `.ftype("ladder")`, `.drive(amount)`, `.fanchor(amount)`, `.vowel("a")`, `.djf(amount)`                                                                                                  |
| Shaping          | `.shape(amount, level)`, `.distort(amount, level, "curve")`, `.crush(bits)`, `.coarse(factor)`, `.triode(amount)`, `.krush(amount)`, `.kcutoff(hz)`                                      |
| Modulation       | `.tremolo(hz, depth, skew, phase)`, `.tremolosync(rounds)`, `.tremolodepth(depth)`, `.phaser(hz, depth, center, sweep)`, `.phaserdepth`, `.phasercenter`, `.phasersweep`, `.chorus(mix)` |
| Samples          | `.begin(position)`, `.end(position)`, `.loop(1)`, `.loopBegin(position)`, `.loopEnd(position)`, `.cut(group)`                                                                            |
| Space            | `.pan(position)` (0 left, 1 right), `.bus(number)`, `.dry(level)`                                                                                                                        |
| Delay            | `.delay(send, time, feedback)`, `.delaytime(seconds)`, `.delayfeedback(amount)`, `.delaysync(bars)`                                                                                      |
| Reverb           | `.room(send, size)`, `.roomsize(size)`, `.roomfade(seconds)`, `.roomlp(hz)`, `.roomdim(hz)`, `.roompredelay(seconds)`                                                                    |

Delay and reverb belong to a **bus**: the tracks on one bus share one delay line and one
room, so give them the same `.roomsize()`, or put a track with another room on its own
`.bus(2)`. `song({ each: (track) => track.roomsize(3) }, …)` gives every track one hall.

The engine reads more parameters than have a method. `.set({ squiz: 2, sound: "hh", variant:
3 })` sets any of them by name; a name the compiler does not know warns. Parameter names
are whole words: there are no one-letter names.

## Sounds

Bundled with Walzer, so they play offline and can ship in apps and games:

| Sounds                                                                                                                     | What they are                                    | License   |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ | --------- |
| `sine`, `triangle`, `sawtooth`, `square`, `pulse`, `supersaw`, `user`, `white`, `pink`, `brown`, `z_*`                     | synthesizers                                     | MIT       |
| `keys`, `bell`, `bass`, `sub`, `lead`, `pluck`, `pad`, `kickSynth`, `snareSynth`, `hatSynth`, `clap`                       | Walzer's synth presets: a wave with its envelope | MIT       |
| `bd`, `sd`, `hh`, `oh`, `cp`, `rim`, `cr`, `rd`, `lt`, `mt`, `ht`, `cb`, `sh`, `tb`, `misc`, `pulseKick`                   | the default drum kit (uzu-drumkit), `bd:3` etc.  | Unlicense |
| `kick`, `kick808`, `kickSoft`, `snare`, `snareSoft`, `snareElectronic`, `hat`, `openhat`, `crash`, `tom`, `snap`, `swoosh` | drum and transition recordings (Sonic Pi)        | CC0       |
| `grand` (also `piano`), `tubularBells`, `timpani`, `timpaniRoll`, `gong`, `cymbalSwell`, `bassDrum`                        | a Kawai grand and orchestral percussion (VCSL)   | CC0       |
| `vibraphone`, `harp`, `marimba`, `kalimba_tanzania`                                                                        | tuned percussion and a concert harp (VCSL)       | CC0       |
| `voxAh`, `voxOh`, `voxEh`, `voxOo`                                                                                         | one singer's held syllables, tuned to the note   | CC0       |
| `warmPad`, `brassChord`, `brassLead`                                                                                       | FluidR3 soundfont instruments                    | MIT       |
| `kalimba`, `glass`, `shaker`, `rimclick`                                                                                   | made for Walzer                                  | MIT       |

Fetched on demand when a track names them (the editor loads them; a native build has only what
you give it):

| Sounds                                                   | From                               | License                   |
| -------------------------------------------------------- | ---------------------------------- | ------------------------- |
| `gm_*` (`gm_flute`, `gm_epiano1`, `gm_acoustic_bass`, …) | FluidR3 General MIDI soundfonts    | MIT                       |
| VCSL instruments (`glockenspiel`, `sax`, `flute`, …)     | Versilian Community Sample Library | CC0                       |
| anything loaded with `samples(...)`                      | the URL or repository it names     | whatever that source says |

Pitched samples play their recorded pitch without a note and follow the note against their
root. Recordings ring to their natural end unless `.gate()`, `.release()` or `.loop()` cuts
them. A sound with several files plays the first; `"bd:2"` or `.variant(2)` picks another,
wrapping around. An unknown name warns (`Unknown sound "nope"; it plays as a sine.`). See
[LICENSING.md](LICENSING.md) for where each sound comes from.

### Your own samples

`samples()` loads sounds for the song that follows it:

| Call                                                                                     | Loads                                                                                                    |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `samples({ thud: "thud.wav", hats: ["a.wav", "b.wav"] }, "https://example.com/sounds/")` | files by name; a list gives a sound its variants                                                         |
| `samples({ keys: { c3: "k3.wav", c4: "k4.wav" } }, base)`                                | a pitched instrument: files by the note they were recorded at                                            |
| `samples("https://example.com/sounds/map.json")`                                         | a sample map: a JSON file of names and files                                                             |
| `samples("github:user/repo")`                                                            | the sample map named `strudel.json` at the root of a repository (`github:user/repo/branch` for a branch) |

Files can be WAV, FLAC, AIFF, MP3 or Ogg Vorbis. The editor also plays the other formats
the browser decodes (AAC, Opus, …, depending on the browser); `npm run render` cannot.

`samples()` takes an options object as its last argument: `samples("github:user/repo",
{ overwrite: false })`. With `overwrite: true` the source's sounds replace Walzer's own of
the same name for that song (`bd`, `sd`, presets, bundled and on-demand sounds; synth waves
such as `sine` stay first). With `overwrite: false` they only add names Walzer does not
have. The default is `true`, except for packs without a permissive licence, which default to
`false`; the two Walzer knows of are Dirt-Samples and the drum machines pack
([below](#opt-in-packs-dirt-samples-and-drum-machines)).

Walzer cannot read the licence of a pack loaded by address, so such a pack defaults to
`overwrite: true`. To know which of its sounds replace Walzer's, the editor fetches its
sample map, uncached, once the code has rested for a second (`compileWithPacks` does the
same); an address that fails is not tried again for a minute. Until the map has arrived,
and when it cannot be fetched (the compiler then warns), the pack only fills gaps. Its
audio stays labelled as unknown licence: it is not cached, and exports of a song that uses
it warn.

### Opt-in packs: Dirt-Samples and drum machines

Dirt-Samples (`jvbass`, `arpy`, `casio`, `breaks165`, …) and the drum machines pack
(`.bank()` with a machine name) have no verified licence. Walzer never bundles or caches
them; they play only when a song opts in with:

```text
samples('github:tidalcycles/dirt-samples'); // no overall licence (some folders have their own terms): fetched at runtime, do not ship
samples('github:geikha/tidal-drum-machines'); // no licence published: fetched at runtime, do not ship
```

Both default to `overwrite: false` (they only add names Walzer does not have unless you pass
`{ overwrite: true }`). Without the opt-in line, a Dirt-Samples name warns and plays a sine
and a bank's notes are dropped; when you paste a song that needs one, the editor adds the
line for you. Do not ship songs or exports that use them. See
[LICENSING.md](LICENSING.md#sounds-loaded-on-demand) for the full rules.

## The song

`song(options, tracks)`, once per file, is what the module exports:

| Option      | Meaning                                                                   |
| ----------- | ------------------------------------------------------------------------- |
| `title`     | shown in the editor and stored in the score                               |
| `bpm`       | beats per minute, four beats per bar (120 by default; 20 to 999)          |
| `bars`      | length of the loop in bars (8 by default; up to 1024)                     |
| `seed`      | fixes every random choice (1 by default)                                  |
| `loop`      | `false` plays the song once and then `tail` seconds (0–15) of ringing out |
| `polyphony` | the most voices that sound at once (1 to 256)                             |
| `each`      | a function every track goes through: `(track) => track.roomsize(3)`       |
| `master`    | the output stage, below                                                   |

`master` takes `gain` (default 1, up to 4), `dc` (a high-pass at 5 Hz, 0 turns it off),
`limiter` (`"soft"`, `"hard"` or `"none"`), `ceiling` (dBFS) and an optional `compressor`
with `threshold`, `ratio`, `knee`, `attack`, `release` and `makeup`. For a plain
output without that processing, use `master: { gain: 1, dc: 0, limiter: "none" }`.

### Intensity

A game or app sets an intensity from 0 to 1 while the song plays. In `song()`, a number
groups the tracks that join once the intensity reaches it; tracks written directly always
play. Layers stay in time while silent and fade in and out smoothly.

<!-- prettier-ignore -->
```js
import { chord, degree, song, sound } from "walzerjs";

const pad = chord("<Em7 Cmaj7>").voicing().sound("pad").gain(0.03);
const kick = sound("bd ~ bd ~");
const snare = sound("~ sd ~ [sd sd]").gain(0.5);
const lead = degree("7 [9 11] 12 ~").scale("E4:minor").sound("lead").gain(0.05);

export default song(
  { title: "Encounter", bpm: 132, bars: 4 },
  { pad, 0.35: { kick, snare }, 0.75: { lead } },
);
```

### Sections

`.during("0-8 16-24")` plays a track only in those bars of the loop (counted from 0, end
excluded; fractions work). The track keeps counting bars across the gaps, so its `<…>`
items stay aligned to song bars, and notes and echoes ring through a break. Several tracks
can share windows through a constant: `const groove = "2-8 10-16"`. A later `.during()`
replaces an earlier one. For a section that plays something else, write another part with
its own `.during()` and `stack()` the two.

### Ducking

`.duck(amount, release, by)` dips a track under the kick drums (`bd`, `kick…`, or a track
named `kick`), for the pumping of house and trance bass and pads: `.duck(0.5, 0.2)` lowers
it by half and recovers over 0.2 seconds. `by` names another track to duck under.

## Playing a song in an app

`play()` loads a song's samples and starts it through the Rust engine in an AudioWorklet,
looping seamlessly. Call it from a click or key handler: browsers start sound only after the
user has interacted with the page.

```ts
import { play } from "walzerjs";
import song from "./my-song.music.js";

startButton.onclick = async () => {
  const player = await play(song, { intensity: 0.3, base: "/walzer/" });
  player.setIntensity(0.9); // its song() intensity groups fade in, in time
};
```

A song is what `song()` returns, the code of a song module as a string (it runs with
`new Function`, so pass only code you trust), a `compileProgram()` result, or a score with
its samples packed in (the editor's **JSON** export, parsed). For a player that loads first
and starts later, use the class:

| `Player`                     | What it does                                                             |
| ---------------------------- | ------------------------------------------------------------------------ |
| `new Player(options)`        | makes the player (and its AudioContext, unless one is given)             |
| `load(song)`                 | compiles the song if needed, fetches and decodes its samples             |
| `play(from = 0)`             | starts at `from` seconds within the loop                                 |
| `pause()`, `resume()`        | holds and continues playback                                             |
| `seek(seconds)`              | jumps within the loop; echoes and held notes there sound at once         |
| `setIntensity(0..1)`         | which intensity groups play; they fade in and out smoothly               |
| `setTrackLevel(name, level)` | one track at `level` (1 as written, 0 silent; `undefined` restores)      |
| `update(song)`               | replaces the song at the next bar, without stopping                      |
| `position()`, `loops()`      | seconds within the loop, completed passes                                |
| `ended()`, `analyser()`      | whether a one-shot finished; the Web Audio `AnalyserNode`                |
| `warnings`, `missing`        | compiler warnings; sounds that failed to load (their notes are left out) |
| `dispose()`                  | stops and frees the engine (and closes the context it made)              |

Options: `base`, `audio` and `cache` (where samples come from and are kept, below), `context`
(an AudioContext of the app's), `output` (the node the music goes to; by default the
speakers), `intensity` (default 0.7) and `onProgress` (sample loading).
`play(song, options)` takes the same options plus `from`.

`base` is where Walzer's `public/` folder is served: the engine (`engine/worklet.js`,
`engine/music-engine.wasm`). By default it is the package's own `public/` folder next to the
module, which a dev server reaches; for a production build, copy `public/engine/` into the
app's static files and point `base` at it. Ship `LICENSE` and `public/THIRD_PARTY_NOTICES.txt`
with `public/engine/`: the WASM engine contains the ZzFX port (MIT), and the notice file holds its license text and the engine's crates' notices.

The samples are not part of the package. They are fetched from
Walzer's repository, pinned to a commit (`AUDIO_URL`, exported): the files live in
`public/audio/` there, and a pinned URL always serves the same bytes. Set `audio` to a folder
of your own (a copy of `public/audio/`, e.g. `audio: base + "audio/"`) to serve them
yourself. Other packs (VCSL, soundfonts, and the opt-in
Dirt-Samples and drum machines) load from their own URLs. [embed.html](../embed.html) is a page that plays a
song this way.

The name lists of those packs (which files FluidR3, VCSL, Dirt-Samples and the drum machines
hold, about 300 kB) load on demand too. A song that names none of them never fetches them;
one that does compiles once, loads the lists it needs and compiles again. `Player` does this
itself. To compile without the player, use `compileWithPacks(() => compileProgram(program))`,
or call `loadSamplePacks()` once up front; `compileProgram` alone reports the lists it was
missing in `CompileResult.needs` and plays those sounds as sines.

The player fetches only the files a song uses, when it loads that song: about 0.5–8 MB of
lossless FLAC for the examples, 20 MB for all bundled sounds. It keeps them in
Cache Storage (`cache`, default `"walzer-samples"`; `false` turns it off), so a second visit
loads none of those files again: bundled files are versioned by their content hash and packs
by a pinned commit, so a stored copy is never stale. Audio without a verified licence
(Dirt-Samples, the drum machines pack and other `samples()` sources) is not written to that
cache and is requested with `no-store`, so it is fetched again on each visit.

The editor starts playing as soon as the sounds of the first four seconds have arrived; the
others join at a bar line once they are in. Its dev server serves `public/audio/` itself. A
production build fetches from `AUDIO_URL` and leaves the samples out of `dist/` (3 MB
instead of 23 MB); `VITE_WALZER_AUDIO=local npm run build` ships them with it, and
`VITE_WALZER_AUDIO=<folder URL>` fetches from another copy.

After adding or changing samples: commit and push them, then run
`node scripts/pin-audio.mjs` to move the pin (`tests/audio-url.test.ts` fails until then).

## Agent workflow

1. **Read this file first, every time.** The notation and the function names are
   experimental and change between versions. Always reference the latest docs: this file
   and [CHANGELOG.md](../CHANGELOG.md) of the version you are working with. Do not write a
   song from memory of an earlier version or of a similar language; code written for other
   environments does not run in Walzer.
2. Start from an example in [`examples/`](../examples/) or the song above. Keep one constant
   per track, comment what each part does, and write the chords once.
3. Compile and read the result. `evaluate` runs the code; `compileProgram` returns the Score
   v2 JSON and its warnings:

   ```ts
   import { compileProgram, evaluate, validateScore } from "walzerjs";

   const program = evaluate(source); // throws EvaluationError with line and column
   const { score, warnings } = compileProgram(program);
   console.log(score.bars, score.events.length, program.warnings, warnings);
   console.log(validateScore(score)); // [] when valid
   ```

   Check the loop length in bars (`score.bars`), the number of notes per track and that
   there are no warnings (unknown sounds, unknown parameters, missing bank sounds). In this
   repository, import from `./src/index.ts` instead.

4. Render and listen: `npm run render -- song.music.js --wasm` writes a WAV to `artifacts/`;
   add `--intensity=0.2` or `--intensity=0.95` for other layers. The render fails when a
   sample cannot be loaded: add `--fetch-samples` to download on-demand sounds, or
   `--allow-missing` to render without their notes. The native renderer
   (`npm run native:build`, then `target/release/music-render score.json out.wav 48000 0.7
public/audio --loops 2`) renders a score for several loops, so the wrap can be checked.
5. Check the levels (no clipping, an RMS like the examples') and that the loop wrap has no gap
   or click. Keep the seed when comparing versions.

Compilation is deterministic for a given source and seed; avoid `Math.random()` and
`Date.now()` in songs. The editor runs songs sandboxed; `evaluate()` in Node.js is not a
sandbox, so run only trusted code there.

## Limits

A loop is at most 1024 bars and 2048 seconds, with up to 32 tracks, 16 buses and 100,000
notes. A score may use 16 different reverbs with at most 40 seconds of room size between
them. A notation string has at most 10,000 characters and 16 levels of brackets, and a song's
code at most 100,000 characters. The numbers after `*` and `/` lie between 1/64 and 64, `!`
and the steps of a rhythm go up to 64, `@` up to 256. Tempo is 20–999 bpm.

Mistakes stop the song with a message: a string that cannot be read, a word where a setting
takes a number (`.lpf("bright")`), a method or a `song()` option that does not exist.
