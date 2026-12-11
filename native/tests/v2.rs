//! Score v2: each control family behaves as specified, measured on rendered audio.
use walzer::v2::score::Wave;
use walzer::*;
use serde_json::{json, Value};

const SR: f64 = 48000.0;

/// A one-shot score with a linear master (no saturation), so levels can be measured.
fn score(events: Value) -> Value {
    json!({
        "version": 2, "bpm": 240, "bars": 2, "seconds": 2, "loop": false, "tail": 1, "seed": 7,
        "master": {"gain": 1, "dc": 0, "limiter": "none", "ceiling": 0},
        "tracks": [{"name": "a"}, {"name": "b"}],
        "buses": [{}, {}],
        "events": events
    })
}
/// A synth note measured at full scale: the gain undoes the wave's output level (0.3 for
/// the synths, see `Wave::level`), and without envelope controls it sustains at 1, so
/// levels read as they would from a plain oscillator.
fn note(t: f64, d: f64, wave: &str, midi: f64, p: Value) -> Value {
    json!({"t": t, "d": d, "track": 0, "src": {"wave": wave}, "note": midi, "p": full_scale(wave, p)})
}
fn full_scale(wave: &str, mut p: Value) -> Value {
    let partials = p.get("partials").is_some();
    let level = Wave::from_name(wave).map_or(1.0, |w| w.level(partials)) as f64;
    let map = p.as_object_mut().expect("p is an object");
    let gain = map.get("gain").and_then(Value::as_f64).unwrap_or(1.0);
    map.insert("gain".into(), json!((gain / level).min(10.0)));
    if !["attack", "decay", "sustain", "release"]
        .iter()
        .any(|k| map.contains_key(*k))
    {
        map.insert("sustain".into(), json!(1.0));
    }
    p
}
fn engine(v: &Value) -> Engine {
    Engine::from_json(&v.to_string(), SR).unwrap_or_else(|e| panic!("{e}"))
}
/// Interleaved stereo for `seconds`.
fn render(v: &Value, seconds: f64) -> Vec<f32> {
    let mut e = engine(v);
    render_engine(&mut e, seconds)
}
fn render_engine(e: &mut Engine, seconds: f64) -> Vec<f32> {
    let mut out = vec![0.0; (seconds * SR) as usize * 2];
    for block in out.chunks_mut(512) {
        e.process(block);
    }
    out
}
fn channel(x: &[f32], ch: usize) -> Vec<f32> {
    x.chunks(2).map(|f| f[ch]).collect()
}
fn span(x: &[f32], from: f64, to: f64) -> &[f32] {
    &x[(from * SR) as usize..(to * SR) as usize]
}
fn rms(x: &[f32]) -> f32 {
    (x.iter().map(|v| v * v).sum::<f32>() / x.len().max(1) as f32).sqrt()
}
fn peak(x: &[f32]) -> f32 {
    x.iter().fold(0.0, |m, v| m.max(v.abs()))
}
/// Amplitude of the component at `hz` (Goertzel, Hann-free; windows are many periods long).
fn magnitude(x: &[f32], hz: f64) -> f64 {
    let w = std::f64::consts::TAU * hz / SR;
    let (mut s1, mut s2) = (0.0, 0.0);
    for v in x {
        let s = *v as f64 + 2.0 * w.cos() * s1 - s2;
        s2 = s1;
        s1 = s;
    }
    (s1 * s1 + s2 * s2 - 2.0 * w.cos() * s1 * s2).sqrt() * 2.0 / x.len() as f64
}
/// Frequency from upward zero crossings.
fn frequency(x: &[f32]) -> f64 {
    let crossings: Vec<usize> = (1..x.len())
        .filter(|i| x[i - 1] < 0.0 && x[*i] >= 0.0)
        .collect();
    if crossings.len() < 2 {
        return 0.0;
    }
    (crossings.len() - 1) as f64 * SR / (crossings[crossings.len() - 1] - crossings[0]) as f64
}
fn periods(x: &[f32]) -> Vec<f64> {
    let crossings: Vec<usize> = (1..x.len())
        .filter(|i| x[i - 1] < 0.0 && x[*i] >= 0.0)
        .collect();
    crossings.windows(2).map(|w| (w[1] - w[0]) as f64).collect()
}
fn sine_asset(hz: f64, seconds: f64) -> Value {
    let frames = (seconds * SR) as usize;
    let data: Vec<f32> = (0..frames)
        .map(|i| (std::f64::consts::TAU * hz * i as f64 / SR).sin() as f32 * 0.5)
        .collect();
    json!({"sampleRate": SR, "frames": frames, "data": data})
}
fn hz_note(hz: f64) -> f64 {
    69.0 + 12.0 * (hz / 440.0).log2()
}

#[test]
fn low_high_and_band_pass_shape_the_spectrum_and_q_raises_the_peak() {
    // A 110 Hz saw: harmonics at every multiple.
    let left = |p: Value| {
        let out = render(&score(json!([note(0.0, 1.5, "sawtooth", 45.0, p)])), 1.2);
        channel(&out, 0)[(0.2 * SR) as usize..(1.2 * SR) as usize].to_vec()
    };
    let plain = left(json!({}));
    let (low, high) = (magnitude(&plain, 110.0), magnitude(&plain, 3520.0));
    assert!(low > 0.2 && high > 0.01, "{low} {high}");
    let lp = left(json!({"lpf": 500}));
    assert!(magnitude(&lp, 110.0) / low > 0.9);
    assert!(magnitude(&lp, 3520.0) / high < 0.05);
    let lp24 = left(json!({"lpf": 500, "ftype": "24db"}));
    assert!(magnitude(&lp24, 3520.0) < magnitude(&lp, 3520.0) * 0.2);
    let ladder = left(json!({"lpf": 500, "ftype": "ladder"}));
    assert!(magnitude(&ladder, 3520.0) / high < 0.01);
    let hp = left(json!({"hpf": 2000}));
    assert!(magnitude(&hp, 110.0) / low < 0.02);
    assert!(magnitude(&hp, 3520.0) / high > 0.7);
    let bp = left(json!({"bpf": 990, "bpq": 5}));
    assert!(magnitude(&bp, 990.0) / magnitude(&plain, 990.0) > 0.8);
    assert!(magnitude(&bp, 110.0) / low < 0.1);
    assert!(magnitude(&bp, 3520.0) / high < 0.1);
    // Resonance at the cutoff: a 1 kHz sine through a 1 kHz low-pass.
    let at_cutoff = |q: f64| {
        let p = json!({"lpf": 1000, "lpq": q});
        let out = render(
            &score(json!([note(0.0, 1.0, "sine", hz_note(1000.0), p)])),
            0.8,
        );
        peak(span(&channel(&out, 0), 0.4, 0.8))
    };
    assert!(at_cutoff(20.0) > at_cutoff(0.0) * 5.0);
}

#[test]
fn filter_envelopes_and_djf_move_the_cutoff() {
    let high_at = |p: Value, t: f64| {
        let out = render(&score(json!([note(0.0, 1.5, "sawtooth", 45.0, p)])), 1.2);
        magnitude(span(&channel(&out, 0), t, t + 0.1), 1760.0)
    };
    let env = json!({"lpf": 200, "lpenv": 5, "lpattack": 0.6, "lpsustain": 1});
    assert!(high_at(env.clone(), 0.8) > high_at(env, 0.02) * 10.0);
    // Below 0.5 the DJ filter is a low-pass, above it a high-pass.
    let plain = high_at(json!({}), 0.5);
    assert!(high_at(json!({"djf": 0.2}), 0.5) < plain * 0.1);
    let out = render(
        &score(json!([note(
            0.0,
            1.5,
            "sawtooth",
            45.0,
            json!({"djf": 0.9})
        )])),
        1.0,
    );
    let x = channel(&out, 0);
    assert!(magnitude(span(&x, 0.3, 0.9), 110.0) < 0.02);
}

#[test]
fn adsr_follows_its_segments() {
    let p = json!({"attack": 0.1, "decay": 0.2, "sustain": 0.5, "release": 0.3});
    let out = render(&score(json!([note(0.0, 1.0, "sine", 69.0, p)])), 1.5);
    let x = channel(&out, 0);
    let full = std::f32::consts::FRAC_1_SQRT_2; // center pan
    let level = |t: f64| peak(span(&x, t - 0.0025, t + 0.0025)) / full;
    for (t, expected) in [
        (0.05, 0.5),
        (0.1, 1.0),
        (0.2, 0.75),
        (0.6, 0.5),
        (1.15, 0.25),
    ] {
        assert!((level(t) - expected).abs() < 0.03, "t={t}: {}", level(t));
    }
    assert!(peak(span(&x, 1.31, 1.5)) < 1e-6);
    // Hold keeps the peak level before the decay.
    let p = json!({"attack": 0.05, "hold": 0.2, "decay": 0.1, "sustain": 0.2});
    let out = render(&score(json!([note(0.0, 1.0, "sine", 69.0, p)])), 0.6);
    let x = channel(&out, 0);
    assert!((peak(span(&x, 0.2, 0.25)) / full - 1.0).abs() < 0.02);
    assert!((peak(span(&x, 0.4, 0.5)) / full - 0.2).abs() < 0.02);
}

#[test]
fn gain_velocity_postgain_and_equal_power_pan() {
    let level = |p: Value| {
        let out = render(&score(json!([note(0.0, 1.0, "sine", 69.0, p)])), 0.6);
        (
            peak(span(&channel(&out, 0), 0.3, 0.6)),
            peak(span(&channel(&out, 1), 0.3, 0.6)),
        )
    };
    let (l, r) = level(json!({}));
    assert!((l - std::f32::consts::FRAC_1_SQRT_2).abs() < 0.01 && (l - r).abs() < 1e-4);
    let (l, _) = level(json!({"gain": 0.5, "velocity": 0.5, "postgain": 2}));
    assert!((l - 0.5 * std::f32::consts::FRAC_1_SQRT_2).abs() < 0.01);
    let (l, r) = level(json!({"pan": 0}));
    assert!((l - 1.0).abs() < 0.01 && r < 1e-6);
    let (l, r) = level(json!({"pan": 1}));
    assert!(l < 1e-6 && (r - 1.0).abs() < 0.01);
    // Out-of-range values are clamped, not rejected.
    let (l, r) = level(json!({"pan": 3}));
    assert!(l < 1e-6 && (r - 1.0).abs() < 0.01);
    // Sends: dry 0 leaves nothing without delay or reverb.
    assert_eq!(level(json!({"dry": 0})), (0.0, 0.0));
}

#[test]
fn pitch_envelope_vibrato_accelerate_and_fm_move_the_pitch() {
    let mono = |p: Value, midi: f64| {
        let out = render(&score(json!([note(0.0, 1.5, "sine", midi, p)])), 1.2);
        channel(&out, 0)
    };
    // A lone attack scoops up an octave into the note; a decay falls back down to it.
    let x = mono(json!({"penv": 12}), 60.0);
    let early = frequency(span(&x, 0.005, 0.04));
    let late = frequency(span(&x, 0.4, 0.8));
    assert!(early < 180.0, "{early}");
    assert!((late - 261.6).abs() < 2.0, "{late}");
    let x = mono(json!({"penv": 12, "pdecay": 0.3}), 60.0);
    assert!(frequency(span(&x, 0.002, 0.02)) > 450.0);
    assert!((frequency(span(&x, 0.5, 0.9)) - 261.6).abs() < 2.0);
    // Vibrato: the period swings by about ±6 % (one semitone of depth).
    let x = mono(json!({"vib": 5, "vibmod": 1}), 69.0);
    let p = periods(span(&x, 0.1, 1.0));
    let (lo, hi) = p
        .iter()
        .fold((f64::MAX, 0f64), |(a, b), v| (a.min(*v), b.max(*v)));
    assert!(hi / lo > 1.08, "{lo} {hi}");
    let x = mono(json!({}), 69.0);
    let p = periods(span(&x, 0.1, 1.0));
    let (lo, hi) = p
        .iter()
        .fold((f64::MAX, 0f64), |(a, b), v| (a.min(*v), b.max(*v)));
    assert!(hi / lo < 1.02);
    // Accelerate: octaves per second.
    let x = mono(json!({"accelerate": 1}), 57.0);
    let (a, b) = (frequency(span(&x, 0.0, 0.1)), frequency(span(&x, 1.0, 1.1)));
    assert!((b / a - 2.0).abs() < 0.15, "{a} {b}");
    // FM adds sidebands at carrier ± modulator.
    let x = mono(json!({"fmi": 2, "fmh": 1}), hz_note(400.0));
    let plain = mono(json!({}), hz_note(400.0));
    assert!(magnitude(span(&x, 0.2, 1.0), 800.0) > 0.1);
    assert!(magnitude(span(&plain, 0.2, 1.0), 800.0) < 0.01);
}

#[test]
fn crush_coarse_shape_and_distortion() {
    let x = |p: Value| {
        let out = render(&score(json!([note(0.0, 1.0, "sine", 57.0, p)])), 0.8);
        span(&channel(&out, 0), 0.2, 0.8).to_vec()
    };
    let crushed = x(json!({"crush": 3}));
    let mut levels: Vec<i64> = crushed.iter().map(|v| (v * 1e5).round() as i64).collect();
    levels.sort();
    levels.dedup();
    // Steps of 1/4 that include zero: 9 levels across ±1.
    assert_eq!(levels.len(), 9, "{levels:?}");
    let coarse = x(json!({"coarse": 4}));
    let runs = coarse.windows(2).filter(|w| w[0] != w[1]).count();
    assert!(
        (runs as f64 - coarse.len() as f64 / 4.0).abs() < 4.0,
        "{runs}"
    );
    // Waveshapers add odd harmonics to a sine.
    let plain = x(json!({}));
    let third = |s: &[f32]| magnitude(s, 660.0) / magnitude(s, 220.0);
    assert!(third(&plain) < 0.001);
    for p in [
        json!({"shape": 0.8}),
        json!({"distort": 4}),
        json!({"distort": 3, "distorttype": "hard"}),
        json!({"distort": 3, "distorttype": "fold"}),
        json!({"distort": 3, "distorttype": "chebyshev"}),
        json!({"triode": 3}),
        json!({"krush": 1, "kcutoff": 4000}),
    ] {
        assert!(third(&x(p.clone())) > 0.02, "{p}");
    }
    // distortvol scales the result.
    let a = rms(&x(json!({"distort": 3})));
    let b = rms(&x(json!({"distort": 3, "distortvol": 0.5})));
    assert!((b / a - 0.5).abs() < 0.01);
}

#[test]
fn modulation_effects_leave_their_marks() {
    let x = |p: Value| {
        let out = render(&score(json!([note(0.0, 1.6, "sawtooth", 57.0, p)])), 1.5);
        span(&channel(&out, 0), 0.1, 1.5).to_vec()
    };
    // Windows of exactly 22 periods of the 220 Hz saw.
    let envelope =
        |s: &[f32]| -> Vec<f32> { s.as_chunks::<4800>().0.iter().map(|c| rms(c)).collect() };
    let swing = |s: &[f32]| {
        let e = envelope(s);
        let (lo, hi) = e
            .iter()
            .fold((f32::MAX, 0f32), |(a, b), v| (a.min(*v), b.max(*v)));
        hi / lo.max(1e-9)
    };
    assert!(swing(&x(json!({}))) < 1.05);
    assert!(swing(&x(json!({"tremolo": 1, "tremolodepth": 1}))) > 5.0);
    let phased = x(json!({"phaserrate": 2, "phaserdepth": 1}));
    assert!(phased
        .iter()
        .zip(x(json!({})))
        .any(|(a, b)| (a - b).abs() > 0.05));
    // Ring modulation moves energy to the sum and difference frequencies.
    let sine = |p: Value| {
        let out = render(
            &score(json!([note(0.0, 1.6, "sine", hz_note(500.0), p)])),
            1.2,
        );
        span(&channel(&out, 0), 0.2, 1.2).to_vec()
    };
    let ring = sine(json!({"ring": 1, "ringf": 200}));
    assert!(magnitude(&ring, 700.0) > 0.15 && magnitude(&ring, 300.0) > 0.15);
    assert!(magnitude(&ring, 500.0) < 0.05);
    // A frequency shifter moves the sine by fshift × fshiftnote Hz, without a mirror image.
    let shifted = sine(json!({"fshift": 1, "fshiftnote": 150}));
    assert!(
        magnitude(&shifted, 650.0) > 0.5,
        "{} {} {}",
        magnitude(&shifted, 650.0),
        magnitude(&shifted, 350.0),
        rms(&shifted)
    );
    assert!(magnitude(&shifted, 350.0) < 0.05);
    // Vowel formants: "a" keeps more of 1080 Hz than "i".
    let a = x(json!({"vowel": "a"}));
    let i = x(json!({"vowel": "i"}));
    assert!(magnitude(&a, 1100.0) > magnitude(&i, 1100.0) * 2.0);
    for p in [
        json!({"chorus": 0.8}),
        json!({"leslie": 1}),
        json!({"comb": 0.5}),
        json!({"squiz": 4}),
        json!({"waveloss": 40}),
        json!({"waveloss": 40, "mode": 2}),
        json!({"octer": 1, "octersub": 1, "octersubsub": 1}),
        json!({"stretch": 1}),
        json!({"transient": [1, -0.5]}),
        json!({"compressor": -30, "compressorRatio": 10}),
        json!({"lbrick": 0.9}),
        json!({"hbrick": 0.2}),
    ] {
        let y = x(p.clone());
        assert!(y.iter().all(|v| v.is_finite()) && rms(&y) > 0.01, "{p}");
        assert!(
            y.iter()
                .zip(x(json!({})))
                .any(|(a, b)| (a - b).abs() > 0.01),
            "{p}"
        );
    }
    // Octave down: energy at half the frequency.
    let sub = sine(json!({"octersub": 1}));
    assert!(magnitude(&sub, 250.0) > 0.05);
    // Stretch raises the pitch by f + 1 while keeping the timing.
    let up = sine(json!({"stretch": 1}));
    assert!(magnitude(&up, 1000.0) > magnitude(&up, 500.0));
}

#[test]
fn every_source_renders_audibly() {
    let mut events = Vec::new();
    for wave in [
        "sine",
        "triangle",
        "sawtooth",
        "square",
        "pulse",
        "supersaw",
        "white",
        "pink",
        "brown",
        "crackle",
        "z_sine",
        "z_sawtooth",
        "z_square",
        "z_tan",
        "z_noise",
        "kick",
        "snare",
        "hat",
        "clap",
        "zzfx",
    ] {
        events.push((wave, json!({})));
    }
    events.push((
        "user",
        json!({"partials": [1, 0.5, 0.25], "phases": [0, 0.25]}),
    ));
    events.push(("sawtooth", json!({"partials": [1, 0, 1]})));
    events.push(("pulse", json!({"pw": 0.2, "pwrate": 2, "pwsweep": 0.5})));
    events.push((
        "bytebeat",
        json!({"byteBeatExpression": "t*(t>>8|t>>9)&46&t>>8"}),
    ));
    events.push((
        "z_sine",
        json!({"zzfx": [1, 0.05, 440, 0, 0.1, 0.2, 0, 1, 10, 0, 50, 0.05, 0, 0, 0, 0, 0.05]}),
    ));
    events.push(("crackle", json!({"density": 0.5})));
    events.push(("sine", json!({"noise": 0.5})));
    events.push((
        "triangle",
        json!({"fmi": 3, "fmh": 2, "fmwave": "pink", "fmattack": 0.1}),
    ));
    for (wave, p) in events {
        let out = render(&score(json!([note(0.0, 0.3, wave, 60.0, p.clone())])), 0.6);
        let x = channel(&out, 0);
        assert!(
            x.iter().all(|v| v.is_finite() && v.abs() < 4.0),
            "{wave} {p}"
        );
        // The crackle is faint by design (`Wave::level`).
        let floor = if wave == "crackle" { 0.0005 } else { 0.005 };
        assert!(rms(span(&x, 0.0, 0.3)) > floor, "{wave} {p} is silent");
    }
    // Supersaw spreads its voices across the stereo field.
    let out = render(
        &score(json!([note(
            0.0,
            0.5,
            "supersaw",
            48.0,
            json!({"spread": 1})
        )])),
        0.4,
    );
    let (l, r) = (channel(&out, 0), channel(&out, 1));
    assert!(l.iter().zip(&r).any(|(a, b)| (a - b).abs() > 0.05));
    // Pulse width changes the spectrum: pw 0 is a square (no second harmonic), pw 0.5 a
    // 25 % pulse (duty = (1 − pw) / 2).
    let harmonic2 = |pw: f64| {
        let out = render(
            &score(json!([note(0.0, 1.0, "pulse", 57.0, json!({"pw": pw}))])),
            0.8,
        );
        magnitude(span(&channel(&out, 0), 0.2, 0.8), 440.0)
    };
    assert!(harmonic2(0.0) < 0.01 && harmonic2(0.5) > 0.1);
}

#[test]
fn wavetable_position_and_warp_pick_the_waveform() {
    // Two single-cycle waveforms of 256 frames: a sine, then a square.
    let table: Vec<f32> = (0..512)
        .map(|i| {
            let phase = (i % 256) as f64 / 256.0;
            let v = if i < 256 {
                (std::f64::consts::TAU * phase).sin()
            } else if phase < 0.5 {
                1.0
            } else {
                -1.0
            };
            v as f32 * 0.5
        })
        .collect();
    let play = |p: Value| {
        let mut s = score(json!([{"t": 0, "d": 1.0, "track": 0, "note": 57,
            "src": {"wavetable": "table", "frame": 256}, "p": p}]));
        s["assets"] = json!({"table": {"sampleRate": SR, "frames": 512, "data": table}});
        span(&channel(&render(&s, 0.8), 0), 0.2, 0.8).to_vec()
    };
    let third = |x: &[f32]| magnitude(x, 660.0) / magnitude(x, 220.0);
    assert!(third(&play(json!({"wt": 0}))) < 0.02);
    assert!(third(&play(json!({"wt": 1}))) > 0.25);
    assert!(third(&play(json!({"wt": 0.5}))) > 0.08);
    // A warp bends the read phase of the sine, adding harmonics.
    assert!(third(&play(json!({"wt": 0, "warp": 0.8, "warpmode": "bendp"}))) > 0.02);
}

#[test]
fn sample_rate_follows_note_root_speed_and_region() {
    let play = |src: Value, note: Option<f64>, p: Value| {
        let mut e = json!({"t": 0, "d": 0.05, "track": 0, "src": src, "p": p});
        if let Some(n) = note {
            e["note"] = json!(n);
        }
        let mut s = score(json!([e]));
        s["assets"] = json!({"tone": sine_asset(200.0, 1.0)});
        channel(&render(&s, 2.2), 0)
    };
    let src = json!({"sample": "tone"});
    let x = play(src.clone(), None, json!({}));
    assert!((frequency(span(&x, 0.1, 0.5)) - 200.0).abs() < 1.0);
    // Plays to its end although the gate is 50 ms, then stops.
    assert!(rms(span(&x, 0.9, 0.98)) > 0.1);
    assert!(peak(span(&x, 1.001, 1.2)) < 1e-6);
    let x = play(json!({"sample": "tone", "root": 48}), Some(60.0), json!({}));
    assert!((frequency(span(&x, 0.1, 0.4)) - 400.0).abs() < 2.0);
    assert!(
        peak(span(&x, 0.51, 0.6)) < 1e-6,
        "an octave up halves the length"
    );
    let x = play(src.clone(), None, json!({"speed": 0.5}));
    assert!((frequency(span(&x, 0.1, 0.9)) - 100.0).abs() < 1.0);
    assert!(rms(span(&x, 1.8, 1.95)) > 0.1);
    let x = play(src.clone(), None, json!({"speed": -1}));
    assert!((frequency(span(&x, 0.1, 0.5)) - 200.0).abs() < 1.0);
    assert!(peak(span(&x, 1.001, 1.2)) < 1e-6);
    let x = play(src.clone(), None, json!({"begin": 0.5}));
    assert!(rms(span(&x, 0.4, 0.48)) > 0.1 && peak(span(&x, 0.501, 0.6)) < 1e-6);
    let x = play(src.clone(), None, json!({"end": 0.25}));
    assert!(peak(span(&x, 0.251, 0.4)) < 1e-6);
    // A gated sample stops at the gate plus its release.
    let x = play(json!({"sample": "tone", "gated": true}), None, json!({}));
    assert!(rms(span(&x, 0.02, 0.04)) > 0.1);
    assert!(peak(span(&x, 0.062, 0.2)) < 1e-6);
}

#[test]
fn sustain_loops_outlive_the_recording() {
    let mut s = score(json!([{"t": 0, "d": 1.0, "track": 0, "note": 48,
        "src": {"sample": "tone", "loop": [0.01, 0.05]}}]));
    s["assets"] = json!({"tone": sine_asset(200.0, 0.06)});
    let x = channel(&render(&s, 1.5), 0);
    assert!((frequency(span(&x, 0.3, 0.9)) - 200.0).abs() < 2.0);
    assert!(rms(span(&x, 0.8, 0.9)) > 0.1);
    // Looped samples release over 0.1 s by default.
    assert!(peak(span(&x, 1.101, 1.3)) < 1e-6);
}

#[test]
fn a_cut_group_stops_the_sounding_voice() {
    let events = |cut: bool| {
        let p = if cut { json!({"cut": 1}) } else { json!({}) };
        let mut s = score(json!([
            {"t": 0, "d": 0.1, "track": 0, "src": {"sample": "open"}, "p": p},
            {"t": 0.3, "d": 0.01, "track": 1, "src": {"sample": "closed"}, "p": p}
        ]));
        s["assets"] = json!({"open": sine_asset(300.0, 1.0), "closed": sine_asset(900.0, 0.02)});
        channel(&render(&s, 1.2), 0)
    };
    assert!(rms(span(&events(false), 0.4, 0.8)) > 0.1);
    let choked = events(true);
    assert!(peak(span(&choked, 0.32, 0.8)) < 1e-6);
    assert!(rms(span(&choked, 0.1, 0.29)) > 0.1);
}

#[test]
fn maximum_polyphony_fades_the_oldest_voice() {
    let events: Vec<Value> = (0..6)
        .map(|i| {
            note(
                0.1 * i as f64,
                1.5,
                "sine",
                60.0 + 7.0 * i as f64,
                json!({}),
            )
        })
        .collect();
    let mut s = score(json!(events));
    s["maxPolyphony"] = json!(4);
    let mut e = engine(&s);
    let out = render_engine(&mut e, 0.6);
    assert!(e.active_voices() <= 4);
    let x = channel(&out, 0);
    // The first two notes (MIDI 60, 67) fade out when the fifth and sixth start.
    // Silent but for the leakage of the louder neighbors into a 50 ms window (a sounding
    // voice would measure about 0.7).
    let first = magnitude(span(&x, 0.55, 0.6), 261.63);
    assert!(first < 0.02, "{first}");
    assert!(
        magnitude(
            span(&x, 0.55, 0.6),
            440.0 * (2f64).powf((88.0 - 69.0) / 12.0)
        ) > 0.05
    );
}

#[test]
fn delay_echoes_with_decaying_feedback_and_glides_on_changes() {
    let mut s = score(json!([note(
        0.0,
        0.01,
        "sine",
        81.0,
        json!({"delay": 1, "dry": 0, "release": 0.001})
    )]));
    s["buses"] = json!([{"delaytime": 0.1, "delayfeedback": 0.5}]);
    let x = channel(&render(&s, 0.6), 0);
    assert!(peak(span(&x, 0.0, 0.095)) < 1e-6);
    let echo = |k: f64| peak(span(&x, k * 0.1, k * 0.1 + 0.015));
    assert!(echo(1.0) > 0.3);
    assert!((echo(2.0) / echo(1.0) - 0.5).abs() < 0.02);
    assert!((echo(3.0) / echo(1.0) - 0.25).abs() < 0.02);
    // A timed change moves later echoes to the new spacing.
    s["buses"][0]["changes"] = json!([{"t": 0.15, "delaytime": 0.05}]);
    let x = channel(&render(&s, 0.6), 0);
    assert!(echo(1.0) > 0.3);
    assert!(peak(span(&x, 0.3, 0.6)) > 0.0);
    let original = channel(&render(&score(json!([])), 0.1), 0);
    assert!(original.iter().all(|v| *v == 0.0));
}

#[test]
fn bus_changes_replay_on_every_pass() {
    let beep = |t: f64| {
        note(
            t,
            0.01,
            "sine",
            81.0,
            json!({"delay": 1, "dry": 0, "release": 0.001}),
        )
    };
    let mut s = score(json!([beep(0.0), beep(1.2)]));
    s["loop"] = json!(true);
    s["buses"] =
        json!([{"delaytime": 0.1, "delayfeedback": 0, "changes": [{"t": 1.0, "delaytime": 0.3}]}]);
    let x = channel(&render(&s, 4.0), 0);
    let echo = |t: f64| peak(span(&x, t, t + 0.015));
    for pass in [0.0, 2.0] {
        assert!(echo(pass + 0.1) > 0.3, "pass at {pass}: echo after 0.1 s");
        assert!(
            echo(pass + 1.5) > 0.3,
            "pass at {pass}: echo after the change"
        );
        assert!(echo(pass + 1.3) < 1e-6);
    }
}

#[test]
fn thousands_of_simultaneous_events_start_at_most_the_pool() {
    let events: Vec<Value> = (0..5000)
        .map(|i| {
            note(
                0.0,
                0.5,
                "sine",
                40.0 + (i % 60) as f64,
                json!({"gain": 0.01}),
            )
        })
        .collect();
    let mut e = engine(&score(json!(events)));
    let started = std::time::Instant::now();
    let out = render_engine(&mut e, 0.1);
    assert!(started.elapsed().as_secs_f64() < 1.0);
    assert!(e.active_voices() <= 128 + 32);
    assert!(out.iter().all(|v| v.is_finite()));
}

#[test]
fn a_jump_into_a_long_zzfx_note_is_quick() {
    let s = score(json!([note(
        0.0,
        1.9,
        "z_sawtooth",
        60.0,
        json!({"slide": 0.5})
    )]));
    let mut e = engine(&s);
    let started = std::time::Instant::now();
    e.jump((1.5 * SR) as u64);
    assert!(started.elapsed().as_secs_f64() < 0.1);
    assert_eq!(e.active_voices(), 1);
    assert!(rms(&render_engine(&mut e, 0.2)) > 0.01);
}

#[test]
fn reverb_tail_length_tracks_roomsize() {
    let tail = |size: f64, kind: &str| {
        let mut s = score(json!([note(
            0.0,
            0.02,
            "sine",
            69.0,
            json!({"room": 1, "dry": 0})
        )]));
        s["buses"] = json!([{"roomsize": size, "roomtype": kind}]);
        s["tail"] = json!(8);
        let x = channel(&render(&s, 9.0), 0);
        let envelope: Vec<f32> = x.chunks(2400).map(rms).collect();
        let max = envelope.iter().fold(0f32, |m, v| m.max(*v));
        assert!(max > 1e-4, "{kind} reverb is silent");
        envelope.iter().rposition(|v| *v > max * 0.01).unwrap() as f64 * 0.05
    };
    let (short, long) = (tail(0.5, "generated"), tail(3.0, "generated"));
    assert!(long > short * 3.0, "{short} {long}");
    let (short, long) = (tail(0.5, "algorithmic"), tail(4.0, "algorithmic"));
    assert!(long > short * 2.0, "{short} {long}");
}

#[test]
fn impulse_responses_from_samples_convolve() {
    // An impulse with a single spike after 0.1 s echoes the note once.
    let mut ir = vec![0.0f32; 9600];
    ir[0] = 0.5;
    ir[4800] = 0.5;
    let mut s = score(json!([note(
        0.0,
        0.01,
        "sine",
        81.0,
        json!({"room": 1, "dry": 0, "release": 0.001})
    )]));
    s["assets"] = json!({"hall": {"sampleRate": SR, "frames": 9600, "data": ir}});
    s["buses"] = json!([{"ir": "hall"}]);
    let x = channel(&render(&s, 0.5), 0);
    let direct = peak(span(&x, 0.0, 0.02));
    let echo = peak(span(&x, 0.1, 0.12));
    assert!(
        direct > 0.0 && (echo / direct - 1.0).abs() < 0.01,
        "{direct} {echo}"
    );
    assert!(peak(span(&x, 0.03, 0.095)) < 1e-6);
    // Half speed stretches it: the echo arrives after 0.2 s.
    s["buses"][0]["irspeed"] = json!(0.5);
    let x = channel(&render(&s, 0.5), 0);
    assert!(peak(span(&x, 0.2, 0.22)) > direct * 0.5);
}

#[test]
fn ducking_dips_the_target_bus_and_recovers() {
    let build = |duck: bool| {
        let mut trigger = json!({"t": 0.5, "d": 0.1, "track": 1, "bus": 0,
            "src": {"wave": "sine"}, "note": 60, "p": {"postgain": 0}});
        if duck {
            trigger["p"]["duckbus"] = json!([1]);
            trigger["p"]["duckdepth"] = json!([0.8]);
            trigger["p"]["duckattack"] = json!([0.2]);
            trigger["p"]["duckonset"] = json!([0.01]);
        }
        let pad = json!({"t": 0, "d": 1.8, "track": 0, "bus": 1,
            "src": {"wave": "sine"}, "note": 69});
        channel(&render(&score(json!([pad, trigger])), 1.5), 0)
    };
    let (dry, ducked) = (build(false), build(true));
    assert_eq!(&dry[..(0.5 * SR) as usize], &ducked[..(0.5 * SR) as usize]);
    assert!(rms(span(&ducked, 0.512, 0.53)) < rms(span(&dry, 0.512, 0.53)) * 0.25);
    assert!(rms(span(&ducked, 0.8, 1.2)) > rms(span(&dry, 0.8, 1.2)) * 0.99);
}

#[test]
fn tracks_scale_their_voices_and_fade_with_intensity() {
    let mut s = score(json!([note(0.0, 1.0, "sine", 69.0, json!({}))]));
    s["tracks"][0]["gain"] = json!(0.5);
    let x = channel(&render(&s, 0.5), 0);
    assert!((peak(span(&x, 0.2, 0.5)) - 0.5 * std::f32::consts::FRAC_1_SQRT_2).abs() < 0.01);
    s["tracks"][0]["intensity"] = json!(0.9);
    let mut e = engine(&s);
    e.set_intensity(0.3);
    let quiet = render_engine(&mut e, 0.5);
    assert!(peak(&quiet) < 1e-6);
    e.set_intensity(1.0);
    let loud = render_engine(&mut e, 0.4);
    assert!(peak(&loud[(0.2 * SR) as usize * 2..]) > 0.3);
}

#[test]
fn a_track_trim_changes_its_level_within_a_few_milliseconds() {
    let s = score(json!([note(0.0, 2.0, "sine", 69.0, json!({}))]));
    let mut e = engine(&s);
    let full = render_engine(&mut e, 0.5);
    let level = peak(&full[(0.2 * SR) as usize * 2..]);
    // Mid-note, like a fader: the sounding note follows within about 0.1 s, without a click.
    e.set_track_trim(0, 0.25);
    let after = render_engine(&mut e, 0.5);
    assert!((peak(&after[(0.1 * SR) as usize * 2..]) - 0.25 * level).abs() < 0.01);
    let steps = after.windows(2).map(|w| (w[1] - w[0]).abs());
    assert!(steps.fold(0.0f32, f32::max) < 0.05);
    e.set_track_trim(0, 1.0);
    let back = render_engine(&mut e, 0.5);
    assert!((peak(&back[(0.1 * SR) as usize * 2..]) - level).abs() < 0.01);
    // Out-of-range tracks and non-finite values are ignored.
    e.set_track_trim(7, 0.0);
    e.set_track_trim(0, f32::NAN);
}

fn looping() -> Value {
    let mut s = score(json!([
        {"t": 0, "d": 0.05, "track": 1, "src": {"wave": "sine"}, "note": 81,
            "p": full_scale("sine", json!({"pan": 1}))},
        {"t": 1.9, "d": 0.5, "track": 0, "src": {"wave": "sine"}, "note": 57,
            "p": full_scale("sine", json!({"pan": 0}))}
    ]));
    s["loop"] = json!(true);
    s
}

#[test]
fn loops_wrap_seamlessly_and_the_next_pass_starts_exactly_on_time() {
    let mut e = engine(&looping());
    assert!(e.is_looping() && e.length_frames() == u64::MAX);
    let out = render_engine(&mut e, 4.5);
    let (l, r) = (channel(&out, 0), channel(&out, 1));
    // The note of the last cycle rings across the wrap (left channel only).
    assert!(magnitude(span(&l, 2.05, 2.35), 220.0) > 0.5);
    assert!(magnitude(span(&l, 4.05, 4.35), 220.0) > 0.5);
    // The first note sounds at exactly 0, `seconds` and 2 × `seconds` (right channel only).
    for start in [0usize, 96000, 192000] {
        assert!(r[..start].iter().rev().take(1000).all(|v| *v == 0.0) || start == 0);
        let first = r[start..].iter().position(|v| *v != 0.0).unwrap() + start;
        assert_eq!(first, start + 1, "the attack starts from 0 at the onset");
    }
    assert_eq!(e.loop_count(), 2);
    assert_eq!(e.position(), (0.5 * SR) as u64);
    assert_eq!(e.timeline_frame(), (4.5 * SR) as u64);
    // Every pass sounds the same once the first has filled the wrap.
    assert_eq!(
        &l[(2.0 * SR) as usize..(4.0 * SR) as usize].len(),
        &((2.0 * SR) as usize)
    );
    let second = &out[(2.0 * SR) as usize * 2..(4.0 * SR) as usize * 2];
    let third = &out[(4.0 * SR) as usize * 2..(4.5 * SR) as usize * 2];
    assert_eq!(&second[..third.len()], third);
}

#[test]
fn finish_after_plays_whole_loops_then_the_tail() {
    let mut e = engine(&looping());
    render_engine(&mut e, 0.5);
    e.finish_after(2, 1.0);
    assert_eq!(e.length_frames(), (5.0 * SR) as u64);
    let out = render_engine(&mut e, 6.0);
    let l = channel(&out, 0);
    // The note of the second pass still rings after the end of the loops (from 4.0 s).
    assert!(magnitude(span(&l, 3.55, 3.85), 220.0) > 0.5);
    assert!(
        peak(span(&channel(&out, 1), 4.0, 4.5)) < 1e-6,
        "no third pass"
    );
    assert!(l[(4.5 * SR) as usize..].iter().all(|v| *v == 0.0));
}

#[test]
fn one_shot_scores_stop_after_their_tail() {
    let mut s = score(json!([note(1.8, 0.5, "sine", 69.0, json!({}))]));
    s["tail"] = json!(0.5);
    let mut e = engine(&s);
    assert_eq!(e.length_frames(), (2.5 * SR) as u64);
    let out = render_engine(&mut e, 3.0);
    let x = channel(&out, 0);
    // The gate runs past `seconds` and still sounds.
    assert!(rms(span(&x, 2.1, 2.25)) > 0.3);
    assert!(x[(2.5 * SR) as usize..].iter().all(|v| *v == 0.0));
    assert_eq!(e.loop_count(), 0);
    assert_eq!(e.position(), (2.5 * SR) as u64);
}

#[test]
fn jump_picks_up_held_notes_and_notes_across_the_wrap() {
    let s = score(json!([note(0.0, 1.5, "sine", 69.0, json!({}))]));
    let reference = channel(&render(&s, 1.0), 0);
    let mut e = engine(&s);
    e.jump((0.5 * SR) as u64);
    assert_eq!(e.active_voices(), 1);
    let heard = channel(&render_engine(&mut e, 0.5), 0);
    assert!(heard[0].abs() < 1e-3);
    let ratio = rms(span(&heard, 0.1, 0.5)) / rms(span(&reference, 0.6, 1.0));
    assert!((0.98..1.02).contains(&ratio), "{ratio}");
    // In a loop, a jump into the second pass picks up the note ringing across the wrap.
    let mut e = engine(&looping());
    e.jump((2.1 * SR) as u64);
    assert_eq!(e.active_voices(), 1);
    assert_eq!(e.position(), (0.1 * SR) as u64);
    let l = channel(&render_engine(&mut e, 0.2), 0);
    assert!(magnitude(span(&l, 0.01, 0.2), 220.0) > 0.5);
    // On the first pass there is nothing to pick up.
    let mut e = engine(&looping());
    e.jump((0.1 * SR) as u64);
    assert_eq!(e.active_voices(), 0);
}

#[test]
fn live_replacement_hands_over_at_a_bar_line() {
    let events = json!([
        note(0.0, 0.3, "sine", 69.0, json!({"delay": 0.3})),
        note(0.8, 0.5, "sine", 64.0, json!({"room": 0.4})),
        note(1.0, 0.3, "sawtooth", 57.0, json!({"lpf": 800})),
        note(1.5, 0.3, "sine", 72.0, json!({}))
    ]);
    let s = score(events);
    let reference = render(&s, 3.0);
    let boundary = SR as u64; // one bar at 240 bpm
    let mut old = engine(&s);
    let mut mixed = render_engine(&mut old, 1.0);
    old.cut(boundary);
    let mut new = Engine::from_json_sharing(&s.to_string(), SR, &old).unwrap();
    new.seek(boundary, boundary);
    assert_eq!(new.position(), boundary);
    let a = render_engine(&mut old, 2.0);
    let b = render_engine(&mut new, 2.0);
    mixed.extend(a.iter().zip(&b).map(|(x, y)| x + y));
    let error = reference
        .iter()
        .zip(&mixed)
        .fold(0f32, |m, (x, y)| m.max((x - y).abs()));
    assert!(peak(&reference) > 0.1);
    assert!(error < 1e-4, "{error}");
    // A loop with fewer bars starts at the same bar index modulo its own length.
    let mut short = looping();
    short["bars"] = json!(1);
    short["seconds"] = json!(1);
    short["events"] = json!([{"t": 0, "d": 0.1, "track": 0, "src": {"wave": "sine"}, "note": 69}]);
    let mut e = Engine::from_json_sharing(&short.to_string(), SR, &old).unwrap();
    e.seek(3 * boundary, 3 * boundary);
    assert_eq!(e.position(), 0);
    assert_eq!(e.loop_count(), 3);
    let out = render_engine(&mut e, 0.05);
    assert!(peak(&out) > 0.05, "its first event starts at the boundary");
}

#[test]
fn rendering_is_deterministic_and_independent_of_block_size() {
    let mut s = score(json!([
        note(
            0.0,
            0.5,
            "supersaw",
            48.0,
            json!({"lpf": 900, "lpenv": 2, "room": 0.3, "delay": 0.3})
        ),
        note(0.1, 0.4, "white", 60.0, json!({"bpf": 2000, "pan": 0.2})),
        note(
            0.2,
            0.3,
            "z_sawtooth",
            72.0,
            json!({"slide": 2, "zrand": 0.5})
        ),
        note(
            0.3,
            0.6,
            "pink",
            60.0,
            json!({"phaserrate": 1, "tremolo": 3, "chorus": 0.5})
        ),
        note(
            0.4,
            0.2,
            "crackle",
            60.0,
            json!({"density": 0.3, "crush": 6})
        )
    ]));
    s["buses"] =
        json!([{"roomsize": 1.2, "changes": [{"t": 0.5, "roomsize": 2, "delaytime": 0.2}]}, {}]);
    s["loop"] = json!(true);
    let full = render(&s, 2.5);
    assert_eq!(full, render(&s, 2.5));
    for block in [2usize, 254, 1022, 8192] {
        let mut e = engine(&s);
        let mut out = vec![0.0; full.len()];
        for chunk in out.chunks_mut(block) {
            e.process(chunk);
        }
        let error = out
            .iter()
            .zip(&full)
            .fold(0f32, |m, (a, b)| m.max((a - b).abs()));
        assert!(error < 1e-6, "block {block}: {error}");
    }
    // The seed changes every random source.
    s["seed"] = json!(8);
    assert_ne!(full, render(&s, 2.5));
}

#[test]
fn invalid_scores_are_rejected_and_out_of_range_values_clamped() {
    let good = score(json!([note(0.0, 0.5, "sine", 60.0, json!({"gain": 0.5}))]));
    assert!(Engine::from_json(&good.to_string(), SR).is_ok());
    for (pointer, value) in [
        ("/seconds", json!(3)),
        ("/bpm", json!(0)),
        ("/tracks", json!([])),
        ("/buses", json!([])),
        ("/events/0/src", json!({"wave": "typo"})),
        ("/events/0/src", json!({"sample": "missing"})),
        ("/events/0/track", json!(5)),
        ("/events/0/bus", json!(5)),
        ("/events/0/d", json!(0)),
        ("/events/0/t", json!(2.5)),
        ("/events/0/p", json!({"gain": "loud"})),
        ("/events/0/p", json!({"gain": [1, 2]})),
        ("/events/0/p", json!({"duckbus": [7]})),
        ("/events/0/p", json!({"byteBeatExpression": "t+"})),
        ("/maxPolyphony", json!(0)),
        ("/tail", json!(20)),
    ] {
        let mut bad = good.clone();
        let (parent, key) = pointer.rsplit_once('/').unwrap();
        bad.pointer_mut(parent).unwrap()[key] = value;
        assert!(
            Engine::from_json(&bad.to_string(), SR).is_err(),
            "{pointer}"
        );
    }
    let mut many = good.clone();
    let keys: serde_json::Map<String, Value> =
        (0..65).map(|i| (format!("k{i}"), json!(1))).collect();
    many["events"][0]["p"] = Value::Object(keys);
    assert!(Engine::from_json(&many.to_string(), SR).is_err());
    // Clamped and unknown controls load.
    let mut lenient = good.clone();
    lenient["events"][0]["p"] = json!({"gain": 99, "lpf": -5, "mystery": 1, "vowel": "zz"});
    assert!(Engine::from_json(&lenient.to_string(), SR).is_ok());
    // A reverb budget of 16 configurations.
    let mut rooms = good.clone();
    rooms["events"][0]["p"]["room"] = json!(0.5);
    rooms["buses"][0]["changes"] = json!((0..17)
        .map(|i| json!({"t": i as f64 * 0.1, "roomsize": 0.1 + i as f64 * 0.01}))
        .collect::<Vec<_>>());
    assert!(Engine::from_json(&rooms.to_string(), SR).is_err());
}

#[test]
fn assets_must_match_their_pcm_and_may_come_from_the_running_engine() {
    let mut s = score(json!([{"t": 0, "d": 0.1, "track": 0, "src": {"sample": "tone"}}]));
    s["assets"] = json!({"tone": sine_asset(200.0, 0.1)});
    let running = engine(&s);
    // Passed beside the JSON, the metadata must agree with the PCM.
    let mut bare = s.clone();
    bare["assets"]["tone"] = json!({"sampleRate": SR, "frames": 4800});
    let pcm = std::sync::Arc::new(Sample {
        sample_rate: SR as f32,
        data: vec![0.1; 4800],
        right: None,
    });
    let beside: Samples = [("tone".to_string(), pcm.clone())].into();
    assert!(Engine::from_json_with(&bare.to_string(), SR, beside.clone(), None).is_ok());
    bare["assets"]["tone"]["frames"] = json!(4801);
    assert!(Engine::from_json_with(&bare.to_string(), SR, beside, None).is_err());
    // A live reload may leave the PCM (and the asset entry) out.
    let mut live = s.clone();
    live["assets"] = json!({});
    assert!(Engine::from_json(&live.to_string(), SR).is_err());
    let mut e = Engine::from_json_sharing(&live.to_string(), SR, &running).unwrap();
    assert!(rms(&render_engine(&mut e, 0.1)) > 0.05);
}

#[test]
fn v2_c_abi_reports_loops() {
    unsafe {
        let json = looping().to_string();
        let h = music_new();
        assert_eq!(music_load(h, json.as_ptr(), json.len(), SR), 0);
        assert_eq!(music_version(h), 2);
        assert_eq!(music_looping(h), 1);
        assert_eq!(music_loop_seconds(h), 2.0);
        for _ in 0..(2.5 * SR / 4096.0).ceil() as usize {
            music_render(h, 4096);
        }
        let frames = (2.5 * SR / 4096.0).ceil() * 4096.0;
        assert_eq!(music_frame(h), frames);
        assert_eq!(music_loop_count(h), 1.0);
        assert!((music_position(h) - (frames / SR - 2.0)).abs() < 1e-9);
        assert_eq!(music_ended(h), 0);
        music_finish_after(h, 1.0, 0.0);
        for _ in 0..30 {
            music_render(h, 4096);
        }
        assert_eq!(music_ended(h), 1);
        music_jump(h, SR * 2.1);
        assert_eq!(music_active_voices(h), 1);
        music_destroy(h);
        // A handle without a score answers the queries too.
        let h = music_new();
        assert_eq!(music_version(h), 0);
        assert_eq!(music_ended(h), 1);
        music_destroy(h);
    }
}

/// 128 filtered voices and four buses with delay and reverb, faster than real time.
#[test]
fn performance_128_voices_and_four_buses() {
    let mut events = Vec::new();
    for i in 0..128 {
        let wave = ["sawtooth", "square", "supersaw", "triangle"][i % 4];
        let p = json!({
            "lpf": 400 + 30 * i, "lpq": 6, "lpenv": 2, "lpdecay": 0.5,
            "delay": 0.3, "room": 0.3, "pan": (i % 8) as f64 / 7.0,
            "unison": if wave == "supersaw" { 3 } else { 1 }
        });
        let mut e = note(0.0, 12.0, wave, 36.0 + (i % 48) as f64, p);
        e["bus"] = json!(i % 4);
        events.push(e);
    }
    let mut s = score(json!(events));
    s["bars"] = json!(10);
    s["seconds"] = json!(10);
    s["maxPolyphony"] = json!(128);
    s["buses"] = json!((0..4)
        .map(
            |i| json!({"delaytime": 0.1 + 0.05 * i as f64, "delayfeedback": 0.4,
            "roomsize": 1.0 + i as f64})
        )
        .collect::<Vec<_>>());
    s["master"] = json!({"gain": 0.1, "dc": 5, "limiter": "soft", "ceiling": 0});
    let mut e = engine(&s);
    let seconds = 10.0;
    let mut out = vec![0.0; 512 * 2];
    let started = std::time::Instant::now();
    for _ in 0..(seconds * SR / 512.0) as usize {
        e.process(&mut out);
    }
    let elapsed = started.elapsed().as_secs_f64();
    let factor = seconds / elapsed;
    eprintln!("performance: {seconds} s of 128 voices + 4 buses in {elapsed:.3} s = {factor:.1}x real time");
    assert_eq!(e.active_voices(), 128);
    assert!(out.iter().all(|v| v.is_finite()));
    if cfg!(not(debug_assertions)) {
        assert!(factor > 2.0, "only {factor:.2}x real time");
    }
}

#[test]
#[ignore]
fn perf_variants() {
    for (name, p, rooms) in [
        ("saw only", json!({}), false),
        ("saw+lp", json!({"lpf": 800, "lpq": 6}), false),
        (
            "saw+lp+env",
            json!({"lpf": 800, "lpq": 6, "lpenv": 2, "lpdecay": 0.5}),
            false,
        ),
        (
            "saw+sends no buses fx",
            json!({"delay": 0.3, "room": 0.3}),
            false,
        ),
        (
            "saw+sends with buses",
            json!({"delay": 0.3, "room": 0.3}),
            true,
        ),
        ("saw+delay only", json!({"delay": 0.3}), true),
        ("saw+room only", json!({"room": 0.3}), true),
    ] {
        let events: Vec<Value> = (0..128)
            .map(|i| {
                let mut e = note(0.0, 12.0, "sawtooth", 36.0 + (i % 48) as f64, p.clone());
                e["bus"] = json!(i % 4);
                e
            })
            .collect();
        let mut s = score(json!(events));
        s["bars"] = json!(10);
        s["seconds"] = json!(10);
        s["buses"] = json!((0..4)
            .map(|i| if rooms {
                json!({"delaytime": 0.1 + 0.05 * i as f64, "roomsize": 1.0 + i as f64})
            } else {
                json!({})
            })
            .collect::<Vec<_>>());
        let mut e = engine(&s);
        let mut out = vec![0.0; 1024];
        let t = std::time::Instant::now();
        for _ in 0..(5.0 * SR / 512.0) as usize {
            e.process(&mut out);
        }
        eprintln!("{name}: {:.1}x", 5.0 / t.elapsed().as_secs_f64());
    }
}
