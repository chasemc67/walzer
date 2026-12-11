//! Compressed audio for Walzer's Node scripts: `npm run render -- --fetch-samples` decodes MP3
//! (soundfont zones, `samples()` files) and Ogg Vorbis with it, where the browser uses
//! `decodeAudioData`. Built to `scripts/decode.wasm` by `scripts/build-decode.sh`; not part
//! of the engine, and the browser never loads it. WAV, FLAC and AIFF are decoded in
//! TypeScript (src/backends/assets.ts).
//!
//! One decode at a time: `decode_audio` returns the frames per channel and keeps the result
//! until the next call, which `decoded_rate`, `decoded_left` and `decoded_right` read.

use std::cell::RefCell;
use std::io::Cursor;

/// Decoded audio at the stream's own rate: the left (or mono) channel, and the right one.
pub struct Pcm {
    pub rate: u32,
    pub left: Vec<f32>,
    pub right: Option<Vec<f32>>,
}

/// Ogg Vorbis (an Ogg stream whose first packet is a Vorbis header) or MP3; `None` when the
/// bytes are neither, or hold no audio. Channels beyond the second are dropped, and values
/// are clamped to -1..1, the range the engine accepts (lossy decoding can overshoot a little;
/// the bundled soundfont zones were clamped the same way when they were imported).
pub fn decode(bytes: &[u8]) -> Option<Pcm> {
    let mut pcm = if is_vorbis(bytes) {
        vorbis(bytes)?
    } else {
        mp3(bytes)?
    };
    if pcm.left.is_empty() || pcm.rate == 0 {
        return None;
    }
    for v in pcm.left.iter_mut().chain(pcm.right.iter_mut().flatten()) {
        *v = v.clamp(-1.0, 1.0);
    }
    Some(pcm)
}

/// An Ogg page whose first packet starts with the Vorbis identification header.
fn is_vorbis(bytes: &[u8]) -> bool {
    if bytes.len() < 28 || &bytes[..4] != b"OggS" {
        return false;
    }
    let header = 27 + usize::from(bytes[26]);
    bytes.get(header..header + 7) == Some(b"\x01vorbis")
}

/// Encoder delay and padding are trimmed when the stream says how much there is (LAME/Lavc tag).
fn mp3(bytes: &[u8]) -> Option<Pcm> {
    let decoded = nanomp3::decode_all::<f32>(bytes);
    let channels = usize::from(decoded.channels?.num());
    if channels == 1 {
        return Some(Pcm {
            rate: decoded.sample_rate,
            left: decoded.samples,
            right: None,
        });
    }
    let (left, right) = decoded
        .samples
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&[l, r]| (l, r))
        .unzip();
    Some(Pcm {
        rate: decoded.sample_rate,
        left,
        right: Some(right),
    })
}

/// The first logical stream, cut to the granule position of its last page, as the Vorbis spec
/// asks (lewton cuts the last packet only when the stream spans several pages).
fn vorbis(bytes: &[u8]) -> Option<Pcm> {
    let mut reader = lewton::inside_ogg::OggStreamReader::new(Cursor::new(bytes)).ok()?;
    let rate = reader.ident_hdr.audio_sample_rate;
    let stereo = reader.ident_hdr.audio_channels > 1;
    let (mut left, mut right) = (Vec::new(), Vec::new());
    let serial = reader.stream_serial();
    while let Some(packet) = reader.read_dec_packet_generic::<Vec<Vec<f32>>>().ok()? {
        if reader.stream_serial() != serial {
            break; // a chained file: only its first stream
        }
        let mut channels = packet.into_iter();
        left.extend(channels.next().unwrap_or_default());
        if stereo {
            right.extend(channels.next().unwrap_or_default());
        }
    }
    if let Some(end) = last_granule(bytes, serial) {
        let end = usize::try_from(end).unwrap_or(usize::MAX);
        left.truncate(end);
        right.truncate(end);
    }
    Some(Pcm {
        rate,
        left,
        right: stereo.then_some(right),
    })
}

/// The granule position (samples per channel up to its end) of the last page of stream
/// `serial` that has one.
fn last_granule(bytes: &[u8], serial: u32) -> Option<u64> {
    let mut at = 0;
    let mut last = None;
    while let Some(page) = bytes.get(at..at + 27) {
        if &page[..4] != b"OggS" {
            break;
        }
        let segments = usize::from(page[26]);
        let table = bytes.get(at + 27..at + 27 + segments)?;
        let granule = u64::from_le_bytes(page[6..14].try_into().ok()?);
        let page_serial = u32::from_le_bytes(page[14..18].try_into().ok()?);
        if page_serial == serial && granule != u64::MAX {
            last = Some(granule);
        }
        at += 27 + segments + table.iter().map(|&b| usize::from(b)).sum::<usize>();
    }
    last
}

thread_local! {
    static OUTPUT: RefCell<Option<Pcm>> = const { RefCell::new(None) };
}

#[no_mangle]
pub extern "C" fn decode_alloc(len: usize) -> *mut u8 {
    let mut v = vec![0u8; len];
    let ptr = v.as_mut_ptr();
    std::mem::forget(v);
    ptr
}

/// # Safety
/// `ptr` must be null or a live allocation returned by `decode_alloc(len)` with exactly the
/// same length.
#[no_mangle]
pub unsafe extern "C" fn decode_free(ptr: *mut u8, len: usize) {
    if !ptr.is_null() {
        drop(Vec::from_raw_parts(ptr, len, len));
    }
}

/// Decodes `len` bytes at `ptr`; returns the frames per channel, 0 when there is no audio.
///
/// # Safety
/// `ptr` must point to `len` readable bytes (an allocation from `decode_alloc`).
#[no_mangle]
pub unsafe extern "C" fn decode_audio(ptr: *const u8, len: usize) -> u32 {
    let pcm = decode(std::slice::from_raw_parts(ptr, len));
    let frames = pcm.as_ref().map_or(0, |p| p.left.len() as u32);
    OUTPUT.with(|o| *o.borrow_mut() = pcm);
    frames
}

#[no_mangle]
pub extern "C" fn decoded_rate() -> u32 {
    OUTPUT.with(|o| o.borrow().as_ref().map_or(0, |p| p.rate))
}

/// The left (or mono) channel of the last decode, `decode_audio`'s count of f32 values.
#[no_mangle]
pub extern "C" fn decoded_left() -> *const f32 {
    OUTPUT.with(|o| o.borrow().as_ref().map_or(std::ptr::null(), |p| p.left.as_ptr()))
}

/// The right channel of the last decode, or null for mono.
#[no_mangle]
pub extern "C" fn decoded_right() -> *const f32 {
    OUTPUT.with(|o| {
        o.borrow()
            .as_ref()
            .and_then(|p| p.right.as_ref())
            .map_or(std::ptr::null(), |r| r.as_ptr())
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn no_audio_is_none() {
        assert!(super::decode(b"").is_none());
        assert!(super::decode(b"RIFF....WAVE").is_none());
        // An Ogg page that is not Vorbis (Opus) goes to the MP3 decoder, which finds nothing.
        let mut opus = b"OggS".to_vec();
        opus.resize(26, 0);
        opus.extend([1, 19]);
        opus.extend(b"OpusHead");
        opus.resize(64, 0);
        assert!(super::decode(&opus).is_none());
    }
}
