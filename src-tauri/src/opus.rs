// Opus encoding for cutscene lines with libopus itself (vendor/opus, compiled in by build.rs), so the app doesn't
// depend on the web view having an Opus encoder. Same settings as the game's files: CELT only (restricted low
// delay), full band, 20 ms frames, mono, VBR around 52 kbit/s, highest quality. One packet per 20 ms frame.

use std::ffi::CStr;
use std::os::raw::{c_char, c_int, c_uchar};

use tauri::ipc::{InvokeBody, Request, Response};

#[repr(C)]
struct OpusEncoder {
    _private: [u8; 0],
}

extern "C" {
    fn opus_encoder_create(fs: i32, channels: c_int, application: c_int, error: *mut c_int) -> *mut OpusEncoder;
    fn opus_encoder_ctl(st: *mut OpusEncoder, request: c_int, ...) -> c_int;
    fn opus_encode_float(st: *mut OpusEncoder, pcm: *const f32, frame_size: c_int, data: *mut c_uchar, max: i32) -> i32;
    fn opus_encoder_destroy(st: *mut OpusEncoder);
    fn opus_get_version_string() -> *const c_char;
}

// from include/opus_defines.h
const APPLICATION_RESTRICTED_LOWDELAY: c_int = 2051;
const SET_BITRATE: c_int = 4002;
const SET_VBR: c_int = 4006;
const SET_BANDWIDTH: c_int = 4008;
const SET_COMPLEXITY: c_int = 4010;
const BANDWIDTH_FULLBAND: c_int = 1105;

/// 20 ms at 48 kHz.
pub const FRAME: usize = 960;

struct Encoder(*mut OpusEncoder);
impl Drop for Encoder {
    fn drop(&mut self) {
        unsafe { opus_encoder_destroy(self.0) }
    }
}

/// Encode one mono channel (48 kHz, a whole number of 20 ms frames): one packet per frame.
pub fn encode_mono(x: &[f32], bitrate: i32) -> Result<Vec<Vec<u8>>, String> {
    if x.len() % FRAME != 0 {
        return Err("Opus input must be whole 20 ms frames".into());
    }
    let mut err: c_int = 0;
    let e = unsafe { opus_encoder_create(48000, 1, APPLICATION_RESTRICTED_LOWDELAY, &mut err) };
    if e.is_null() || err != 0 {
        return Err(format!("Could not start the Opus encoder (error {err})"));
    }
    let e = Encoder(e);
    for (request, value) in [(SET_BITRATE, bitrate), (SET_VBR, 1), (SET_COMPLEXITY, 10), (SET_BANDWIDTH, BANDWIDTH_FULLBAND)] {
        let r = unsafe { opus_encoder_ctl(e.0, request, value as c_int) };
        if r != 0 {
            return Err(format!("Opus encoder setting {request} failed (error {r})"));
        }
    }
    let mut out = Vec::with_capacity(x.len() / FRAME);
    let mut buf = [0u8; 1500];
    for frame in x.chunks_exact(FRAME) {
        let n = unsafe { opus_encode_float(e.0, frame.as_ptr(), FRAME as c_int, buf.as_mut_ptr(), buf.len() as i32) };
        if n < 0 {
            return Err(format!("Opus encoding failed (error {n})"));
        }
        out.push(buf[..n as usize].to_vec());
    }
    Ok(out)
}

/// The app's command: the request body is the samples (32-bit float, little-endian), the bitrate in the "x-bitrate"
/// header. The reply is each packet as a 2-byte little-endian length, then its bytes.
#[tauri::command]
pub fn opus_encode(request: Request<'_>) -> Result<Response, String> {
    let InvokeBody::Raw(data) = request.body() else { return Err("Expected bytes".into()) };
    if data.len() % 4 != 0 {
        return Err("Expected 32-bit float samples".into());
    }
    let bitrate = request
        .headers()
        .get("x-bitrate")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<i32>().ok())
        .unwrap_or(52000)
        .clamp(6000, 510000);
    let x: Vec<f32> = data.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    let packets = encode_mono(&x, bitrate)?;
    let mut out = Vec::with_capacity(packets.iter().map(|p| p.len() + 2).sum());
    for p in &packets {
        out.extend_from_slice(&(p.len() as u16).to_le_bytes());
        out.extend_from_slice(p);
    }
    Ok(Response::new(out))
}

/// libopus's version, e.g. "libopus 1.6.1".
#[tauri::command]
pub fn opus_version() -> String {
    unsafe { CStr::from_ptr(opus_get_version_string()) }.to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn game_style_packets() {
        let x: Vec<f32> = (0..FRAME * 50).map(|i| 0.4 * (i as f32 * 2.0 * std::f32::consts::PI * 440.0 / 48000.0).sin()).collect();
        let p = encode_mono(&x, 52000).unwrap();
        assert_eq!(p.len(), 50);
        assert!(p.iter().all(|q| q[0] == 0xf8), "every packet: CELT, full band, 20 ms, mono");
        let bytes: usize = p.iter().map(|q| q.len()).sum();
        let kbps = bytes as f64 * 8.0 / 1.0 / 1000.0; // 50 frames = 1 s
        assert!((20.0..90.0).contains(&kbps), "about 52 kbit/s, got {kbps}");
        assert!(encode_mono(&x[..100], 52000).is_err());
        assert!(opus_version().starts_with("libopus"));
    }
}
