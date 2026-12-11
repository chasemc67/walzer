use walzer::{Engine, Sample, Samples};
use std::{
    env,
    fs::File,
    io::{BufWriter, Write},
    path::Path,
    sync::Arc,
};

const USAGE: &str =
    "Usage: music-render score.json output.wav [sample-rate] [intensity] [samples-dir] \
[--loops N] [--tail SECONDS]

Renders a score for N loops (default 1) followed by its tail.";

/// Read `<dir>/<id>.wav` for every id not already present.
fn load_samples<'a>(
    dir: Option<&String>,
    ids: impl Iterator<Item = &'a String>,
    present: impl Fn(&str) -> bool,
) -> Result<Samples, Box<dyn std::error::Error>> {
    let mut samples = Samples::new();
    let Some(dir) = dir else {
        return Ok(samples);
    };
    for id in ids {
        if present(id) || samples.contains_key(id) {
            continue;
        }
        let path = Path::new(dir).join(format!("{id}.wav"));
        let file = std::fs::read(&path).map_err(|e| format!("{}: {e}", path.display()))?;
        let sample = Sample::from_wav(&file).map_err(|e| format!("{}: {e}", path.display()))?;
        samples.insert(id.clone(), Arc::new(sample));
    }
    Ok(samples)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args: Vec<String> = Vec::new();
    let mut loops: u64 = 1;
    let mut tail: Option<f64> = None;
    let mut raw = env::args().skip(1);
    while let Some(arg) = raw.next() {
        match arg.as_str() {
            "--loops" => loops = raw.next().ok_or(USAGE)?.parse()?,
            "--tail" => tail = Some(raw.next().ok_or(USAGE)?.parse()?),
            "-h" | "--help" => {
                println!("{USAGE}");
                return Ok(());
            }
            _ => args.push(arg),
        }
    }
    if args.len() < 2
        || args.len() > 5
        || loops == 0
        || tail.is_some_and(|t| !(0.0..=15.0).contains(&t))
    {
        eprintln!("{USAGE}");
        std::process::exit(2);
    }
    let sr: u32 = args.get(2).map(|s| s.parse()).transpose()?.unwrap_or(48000);
    let intensity: f32 = args.get(3).map(|s| s.parse()).transpose()?.unwrap_or(0.7);
    if !(0.0..=1.0).contains(&intensity) {
        return Err("Intensity must be between 0 and 1".into());
    }
    let json = std::fs::read_to_string(&args[0])?;
    let header: serde_json::Value = serde_json::from_str(&json)?;
    // Assets the score names without inline PCM are read from <samples-dir>/<id>.wav.
    let assets = header["assets"].as_object().cloned().unwrap_or_default();
    let ids: Vec<String> = assets.keys().cloned().collect();
    let samples = load_samples(args.get(4), ids.iter(), |id| {
        assets[id].get("data").is_some()
    })?;
    drop(header);
    let mut engine =
        Engine::from_json_with(&json, sr as f64, samples, None).map_err(std::io::Error::other)?;
    let tail = tail.unwrap_or_else(|| engine.score().tail);
    engine.finish_after(loops, tail);
    engine.set_intensity(intensity);
    let frames = engine.length_frames() as usize;
    let bytes = u32::try_from(frames * 4)?;
    let mut file = BufWriter::new(File::create(&args[1])?);
    file.write_all(b"RIFF")?;
    file.write_all(&(bytes + 36).to_le_bytes())?;
    file.write_all(b"WAVEfmt ")?;
    file.write_all(&16u32.to_le_bytes())?;
    file.write_all(&1u16.to_le_bytes())?;
    file.write_all(&2u16.to_le_bytes())?;
    file.write_all(&sr.to_le_bytes())?;
    file.write_all(&(sr * 4).to_le_bytes())?;
    file.write_all(&4u16.to_le_bytes())?;
    file.write_all(&16u16.to_le_bytes())?;
    file.write_all(b"data")?;
    file.write_all(&bytes.to_le_bytes())?;
    let mut audio = vec![0.0f32; 512 * 2];
    let mut done = 0;
    let mut peak = 0f32;
    let mut energy = 0f64;
    while done < frames {
        let count = (frames - done).min(512);
        engine.process(&mut audio[..count * 2]);
        for &v in &audio[..count * 2] {
            if !v.is_finite() {
                return Err("Non-finite audio".into());
            }
            peak = peak.max(v.abs());
            energy += (v as f64).powi(2);
            file.write_all(&((v.clamp(-1.0, 1.0) * 32767.0).round() as i16).to_le_bytes())?;
        }
        done += count;
    }
    file.flush()?;
    println!(
        "{}: {:0.2}s, {} Hz, peak {:0.3}, RMS {:0.4}",
        args[1],
        frames as f64 / sr as f64,
        sr,
        peak,
        (energy / (frames * 2) as f64).sqrt()
    );
    Ok(())
}
