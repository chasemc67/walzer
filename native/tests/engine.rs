mod common;
use walzer::*;
use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

thread_local! { static COUNT: Cell<Option<usize>> = const { Cell::new(None) }; }
struct CountingAllocator;
fn count() {
    COUNT.with(|c| {
        if let Some(v) = c.get() {
            c.set(Some(v + 1));
        }
    });
}
unsafe impl GlobalAlloc for CountingAllocator {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        count();
        System.alloc(l)
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        count();
        System.dealloc(p, l)
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, n: usize) -> *mut u8 {
        count();
        System.realloc(p, l, n)
    }
    unsafe fn alloc_zeroed(&self, l: Layout) -> *mut u8 {
        count();
        System.alloc_zeroed(l)
    }
}
#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;

#[test]
fn intensity_silences_a_track_below_its_threshold_and_ignores_non_finite_values() {
    let mut engine = Engine::from_json(&common::score(), 48000.0).unwrap();
    engine.set_intensity(0.0);
    engine.set_intensity(f32::NAN);
    let mut output = [1.0; 1024];
    engine.process(&mut output);
    assert!(output.iter().all(|v| *v == 0.0));
    engine.set_intensity(1.0);
    let mut output = [0.0; 9600];
    engine.process(&mut output);
    assert!(output.iter().any(|v| v.abs() > 0.01));
}

#[test]
fn independent_c_handles_load_render_report_errors_and_destroy() {
    unsafe {
        let a = music_new();
        let b = music_new();
        let json = common::score();
        assert_eq!(music_load(a, json.as_ptr(), json.len(), 48000.0), 0);
        assert_eq!(music_load(b, json.as_ptr(), json.len(), 48000.0), 0);
        assert!(!music_render(a, 128).is_null());
        assert!(music_position(a) > 0.0);
        assert_eq!(music_position(b), 0.0);
        assert!(music_render(a, 4097).is_null());
        assert_eq!(music_load(b, b"{}".as_ptr(), 2, 48000.0), -1);
        assert!(music_error_len(b) > 0);
        // Only version 2 loads.
        let other = br#"{"version":1,"seconds":2,"tracks":[],"events":[]}"#;
        assert_eq!(music_load(b, other.as_ptr(), other.len(), 48000.0), -1);
        let message = std::slice::from_raw_parts(music_error_ptr(b), music_error_len(b));
        assert_eq!(message, b"Unsupported score version");
        // A live replacement shares from the running handle, and never from itself.
        assert_eq!(music_load_live(b, a, json.as_ptr(), json.len(), 48000.0), 0);
        assert_eq!(
            music_load_live(b, b, json.as_ptr(), json.len(), 48000.0),
            -1
        );
        music_seek(b, 48000.0, 48000.0);
        assert_eq!(music_position(b), 1.0);
        music_destroy(a);
        music_destroy(b);
        music_destroy(std::ptr::null_mut());
    }
}

fn energy(samples: &[f32]) -> f32 {
    samples.iter().map(|x| x * x).sum::<f32>() / samples.len() as f32
}

#[test]
fn soft_limiter_passes_ordinary_levels_and_rounds_off_peaks() {
    for x in [0.0, 0.1, -0.3, 0.5, -0.5] {
        assert_eq!(effects::soft_limit(x, 1.0), x);
    }
    let mut last = 0.5;
    for i in 1..200 {
        let y = effects::soft_limit(0.5 + i as f64 * 0.05, 1.0);
        assert!(y >= last && y <= 1.0, "monotonic, never above the ceiling");
        last = y;
    }
    // Continuous slope at the knee.
    let slope = (effects::soft_limit(0.5001, 1.0) - 0.5) / 0.0001;
    assert!((slope - 1.0).abs() < 1e-3);
    assert!((effects::soft_limit(-4.0, 0.5) + 0.5).abs() < 1e-3);
}

/// A looping score using every stage that keeps state: all must render, wrap, jump and
/// hand over without touching the heap.
fn rich_v2() -> String {
    let mut events = Vec::new();
    let controls = [
        serde_json::json!({"lpf": 800, "lpenv": 2, "lprate": 3, "lpdepth": 1, "lpq": 8, "delay": 0.4, "room": 0.3}),
        serde_json::json!({"hpf": 300, "bpf": 1200, "ftype": "ladder", "drive": 2, "vowel": "o", "cut": 1}),
        serde_json::json!({"crush": 5, "coarse": 3, "shape": 0.5, "distort": 2, "distorttype": "fold", "triode": 1, "krush": 0.5}),
        serde_json::json!({"squiz": 3, "waveloss": 20, "octer": 0.5, "octersub": 0.5, "ring": 0.5, "ringf": 300, "fshift": 1, "fshiftnote": 50}),
        serde_json::json!({"comb": 0.4, "chorus": 0.5, "leslie": 0.6, "stretch": 1, "transient": [0.5, 0.2], "tremolo": 5, "compressor": -20, "phaserrate": 1}),
        serde_json::json!({"penv": 7, "pdecay": 0.1, "vib": 5, "fmi": 2, "fmh": 1.5, "accelerate": 0.5, "djf": 0.3, "lbrick": 0.2, "hbrick": 0.05}),
    ];
    let waves = [
        "supersaw", "pulse", "z_square", "bytebeat", "pink", "kick", "user", "crackle",
    ];
    for i in 0..48 {
        let mut p = controls[i % controls.len()].clone();
        p["partials"] = serde_json::json!([1, 0.5, 0.3]);
        p["byteBeatExpression"] = serde_json::json!("t*(t>>9|t>>11)&63");
        p["zdelay"] = serde_json::json!(0.05);
        if i % 8 == 5 {
            p["duckbus"] = serde_json::json!([1]);
            p["duckdepth"] = serde_json::json!([0.5]);
        }
        events.push(serde_json::json!({
            "t": i as f64 * 0.04, "d": 0.3 + (i % 5) as f64 * 0.2, "track": i % 2, "bus": i % 3,
            "src": {"wave": waves[i % waves.len()]}, "note": 40 + (i % 30), "p": p
        }));
    }
    events.push(serde_json::json!({"t": 0.5, "d": 1.5, "track": 0, "bus": 2,
        "src": {"sample": "tone", "loop": [0.01, 0.04]}, "note": 60, "p": {"room": 0.5}}));
    events.push(serde_json::json!({"t": 0.7, "d": 0.2, "track": 1,
        "src": {"wavetable": "table", "frame": 64}, "note": 50,
        "p": {"wt": 0.3, "wtenv": 0.5, "wtattack": 0.2, "warp": 0.4, "warpmode": "bendp", "warprate": 2, "warpdepth": 0.3}}));
    let tone: Vec<f32> = (0..2400).map(|i| (i as f32 * 0.05).sin() * 0.5).collect();
    let table: Vec<f32> = (0..256)
        .map(|i| ((i % 64) as f32 / 32.0 - 1.0) * 0.5)
        .collect();
    serde_json::json!({
        "version": 2, "bpm": 120, "bars": 1, "seconds": 2, "loop": true, "seed": 3,
        "maxPolyphony": 24,
        "master": {"gain": 0.6, "dc": 5, "limiter": "soft", "ceiling": -1,
            "compressor": {"threshold": -12, "ratio": 4, "knee": 6, "attack": 0.003, "release": 0.1, "makeup": 0}},
        "tracks": [{"name": "a"}, {"name": "b", "intensity": 0.5, "gain": 0.8}],
        "buses": [
            {"delaytime": 0.2, "changes": [{"t": 1.0, "delaytime": 0.3, "roomsize": 0.8}]},
            {"roomtype": "algorithmic", "roomsize": 2},
            {"ir": "tone", "irspeed": -1}
        ],
        "assets": {
            "tone": {"sampleRate": 48000, "frames": 2400, "data": tone},
            "table": {"sampleRate": 48000, "frames": 256, "data": table}
        },
        "events": events
    })
    .to_string()
}

#[test]
fn score_v2_renders_loops_jumps_and_hands_over_without_allocating() {
    let json = rich_v2();
    let mut engine = Engine::from_json(&json, 48000.0).unwrap();
    let mut buffer = [0.0; 256];
    for _ in 0..10 {
        engine.process(&mut buffer);
    }
    COUNT.with(|c| c.set(Some(0)));
    for block in 0..2000 {
        engine.set_intensity(if block < 300 { 0.4 } else { 0.9 });
        if block == 900 {
            engine.jump(150_000);
        }
        if block == 1400 {
            engine.fade_voices();
            engine.cut(engine.timeline_frame() + 1000);
        }
        if block == 1600 {
            engine.seek(400_000, 400_000);
            engine.finish_after(2, 1.0);
        }
        engine.process(&mut buffer);
    }
    let allocations = COUNT.with(|c| c.replace(None).unwrap());
    assert_eq!(
        allocations, 0,
        "Score v2 rendering allocated or freed heap memory"
    );
    assert!(buffer.iter().all(|v| v.is_finite()));
    // And it makes sound.
    let mut engine = Engine::from_json(&json, 48000.0).unwrap();
    let mut out = vec![0.0; 96000 * 2];
    engine.process(&mut out);
    assert!(energy(&out) > 1e-5);
}
