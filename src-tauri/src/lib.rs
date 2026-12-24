mod install;
mod queue;
mod state;
mod winstate;

use comfywebm_engine::config;
use comfywebm_engine::run::{self, Cancel, RunError};
use comfywebm_engine::{
    naming, plan, proxy, quality, scenes, stab, strip, track, ytdl, Codec, Container, Crop, DownloadProgress, EncodeSpec, Job, MediaInfo, PlanInfo, Preset,
    Segment, Settings, StabMethod, ToolsStatus, UrlInfo,
};
use serde::Serialize;
use state::AppState;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

/// Running downloads by the exact url string the frontend passed.
#[derive(Default)]
struct Downloads(Mutex<HashMap<String, Arc<Cancel>>>);

/// Running timeline picture jobs by kind ("thumbs", "wave"); a new request of
/// a kind cancels the previous one (the user opened another file).
#[derive(Default)]
struct Strips(Mutex<HashMap<&'static str, Arc<Cancel>>>);

fn strip_job<T>(app: &AppHandle, kind: &'static str, f: impl FnOnce(&Cancel) -> Result<T, RunError>) -> Result<T, String> {
    let strips = app.state::<Strips>();
    let cancel = Arc::new(Cancel::new());
    if let Some(old) = strips.0.lock().unwrap().insert(kind, cancel.clone()) {
        old.cancel();
    }
    let res = f(&cancel);
    let mut map = strips.0.lock().unwrap();
    if map.get(kind).is_some_and(|c| Arc::ptr_eq(c, &cancel)) {
        map.remove(kind);
    }
    res.map_err(run_err)
}

/// Stops the preview copy being made, if any.
#[tauri::command]
fn proxy_cancel(strips: State<Strips>) {
    if let Some(c) = strips.0.lock().unwrap().remove("proxy") {
        c.cancel();
    }
}

/// Filmstrip JPEG for the timeline (cached) and its number of thumbnails;
/// `exact`: from every frame, not only key frames.
#[tauri::command]
async fn timeline_thumbs(app: AppHandle, path: String, exact: bool) -> Result<(String, u32), String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ffmpeg = state.ffmpeg()?;
        let info = state.media(&path)?;
        let (out, n) = strip_job(&app, "thumbs", |c| strip::thumbs(&ffmpeg, &info, &state.cache_dir, c, exact))?;
        Ok((out.to_string_lossy().into_owned(), n))
    })
    .await
}

/// A small picture of a file for lists (cached).
#[tauri::command]
async fn poster(app: AppHandle, path: String) -> Result<String, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ffmpeg = state.ffmpeg()?;
        let info = state.media(&path)?;
        Ok(strip::poster(&ffmpeg, &info, &state.cache_dir)?.to_string_lossy().into_owned())
    })
    .await
}

/// The embedded cover picture of a sound file as a PNG in the cache folder (cached).
#[tauri::command]
async fn cover_picture(app: AppHandle, path: String) -> Result<String, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ffmpeg = state.ffmpeg()?;
        let info = state.media(&path)?;
        Ok(strip::cover(&ffmpeg, &info, &state.cache_dir)?.to_string_lossy().into_owned())
    })
    .await
}

/// The quality check (engine quality.rs): VMAF of a 2 s probe of the job, 0..100.
/// A newer check stops one still running.
#[tauri::command]
async fn quality_check(app: AppHandle, spec: EncodeSpec) -> Result<f64, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ffmpeg = state.ffmpeg()?;
        let info = state.source(&spec)?;
        let sources = state.sources(&spec)?;
        let dir = state.cache_dir.join("quality");
        strip_job(&app, "quality", |c| quality::check(&ffmpeg, &spec, &info, state.zscale(), Some(&sources), &dir, c))
    })
    .await
}

/// Follow a box (source display pixels, on the frame at `start`) to `end` (engine track.rs);
/// "track-progress" events while it reads. A newer one stops one still running.
#[tauri::command]
async fn track_box(app: AppHandle, path: String, start: f64, end: f64, rect: comfywebm_engine::Rect) -> Result<Vec<track::TrackPoint>, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ffmpeg = state.ffmpeg()?;
        let info = state.media(&path)?;
        let method = state.settings().track_method.clone().unwrap_or_default();
        let py = install::py_tracker(&app.state::<install::ToolsDir>().0, &method);
        strip_job(&app, "track", |c| {
            let progress = |fraction| {
                let _ = app.emit("track-progress", CutsProgress { path: path.clone(), fraction });
            };
            match &py {
                Some(t) => comfywebm_engine::pytrack::run(&ffmpeg, &info, start, end, rect, t, c, progress, |device| {
                    let _ = app.emit("track-device", TrackDevice { method: t.method.arg(), device: device.to_string() });
                }),
                None => track::run(&ffmpeg, &info, start, end, rect, c, progress),
            }
        })
    })
    .await
}

/// Follow points (source display pixels, on the frame at `start`) to `end` (engine
/// track.rs run_points); "track-progress" events, stopped by track_cancel.
#[tauri::command]
async fn track_points(app: AppHandle, path: String, start: f64, end: f64, points: Vec<(f64, f64)>) -> Result<Vec<track::PointsFrame>, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ffmpeg = state.ffmpeg()?;
        let info = state.media(&path)?;
        strip_job(&app, "track", |c| {
            track::run_points(&ffmpeg, &info, start, end, &points, c, |fraction| {
                let _ = app.emit("track-progress", CutsProgress { path: path.clone(), fraction });
            })
        })
    })
    .await
}

/// Follow the face nearest `near` (source display pixels, on the frame at `start`) to
/// `end` with OpenCV's face finder (engine pytrack.rs run_face): its eyes in each frame.
#[tauri::command]
async fn track_face(app: AppHandle, path: String, start: f64, end: f64, near: (f64, f64)) -> Result<Vec<track::PointsFrame>, String> {
    let Some(t) = install::face_tracker(&app).await? else {
        return Err("Track face uses OpenCV, which comes with VitTrack: Settings > Tools > Tracking > VitTrack > Install.".into());
    };
    blocking(move || {
        let state = app.state::<AppState>();
        let ffmpeg = state.ffmpeg()?;
        let info = state.media(&path)?;
        strip_job(&app, "track", |c| {
            comfywebm_engine::pytrack::run_face(&ffmpeg, &info, start, end, near, &t, c, |fraction| {
                let _ = app.emit("track-progress", CutsProgress { path: path.clone(), fraction });
            })
        })
    })
    .await
}

/// Stops following a box.
#[tauri::command]
fn track_cancel(strips: State<Strips>) {
    if let Some(c) = strips.0.lock().unwrap().remove("track") {
        c.cancel();
    }
}

/// Which Python tracker runs, and on what ("cuda", "mps" or "cpu").
#[derive(Clone, Serialize)]
struct TrackDevice {
    method: &'static str,
    device: String,
}

#[derive(Clone, Serialize)]
struct CutsProgress {
    path: String,
    fraction: f64,
}

/// Scene cut times of the video, in seconds. The video is read once (with
/// "cuts-progress" events) and its per-frame numbers cached, so another
/// sensitivity is worked out without reading it again.
#[tauri::command]
async fn scene_cuts(app: AppHandle, path: String, sensitivity: Option<scenes::Sensitivity>) -> Result<Vec<f64>, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ffmpeg = state.ffmpeg()?;
        let info = state.media(&path)?;
        let a = strip_job(&app, "scenes", |c| {
            scenes::analyze(&ffmpeg, &info, &state.cache_dir, c, |fraction| {
                let _ = app.emit("cuts-progress", CutsProgress { path: path.clone(), fraction });
            })
        })?;
        Ok(scenes::detect(&a, &sensitivity.unwrap_or(scenes::Sensitivity::Normal).params()))
    })
    .await
}

/// Waveform PNG of one audio track for the timeline (cached).
#[tauri::command]
async fn timeline_wave(app: AppHandle, path: String, track: u32) -> Result<String, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ffmpeg = state.ffmpeg()?;
        let info = state.media(&path)?;
        let out = strip_job(&app, "wave", |c| strip::waveform(&ffmpeg, &info, track, &state.cache_dir, c))?;
        Ok(out.to_string_lossy().into_owned())
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CacheInfo {
    dir: String,
    /// preview proxies, samples and timeline pictures
    bytes: u64,
    files: u64,
    /// the default download folder for "Download and edit" (inside the cache dir)
    download_bytes: u64,
}

fn dir_size(dir: &std::path::Path, depth: u32) -> (u64, u64) {
    let mut t = (0, 0);
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            match e.file_type() {
                Ok(ft) if ft.is_dir() && depth < 4 => {
                    let (b, n) = dir_size(&e.path(), depth + 1);
                    t = (t.0 + b, t.1 + n);
                }
                Ok(ft) if ft.is_file() => {
                    t = (t.0 + e.metadata().map(|m| m.len()).unwrap_or(0), t.1 + 1);
                }
                _ => {}
            }
        }
    }
    t
}

#[tauri::command]
async fn cache_info(app: AppHandle) -> Result<CacheInfo, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let dir = &state.cache_dir;
        // only what the app makes: the folder also holds WebView2's own data (EBWebView)
        let (mut bytes, mut files) = (0, 0);
        for sub in ["samples", "strips"] {
            let (b, n) = dir_size(&dir.join(sub), 0);
            bytes += b;
            files += n;
        }
        if let Ok(rd) = std::fs::read_dir(dir) {
            for e in rd.flatten() {
                if e.file_name().to_string_lossy().starts_with("proxy-") {
                    bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
                    files += 1;
                }
            }
        }
        let (download_bytes, _) = dir_size(&dir.join("downloads"), 0);
        Ok(CacheInfo { dir: dir.to_string_lossy().into_owned(), bytes, files, download_bytes })
    })
    .await
}

/// Deletes proxies, samples and timeline pictures; with `downloads`, also the
/// default download folder in the cache dir. Files in use (Windows) are skipped.
#[tauri::command]
async fn cache_clear(app: AppHandle, downloads: bool) -> Result<(), String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let dir = &state.cache_dir;
        if let Ok(rd) = std::fs::read_dir(dir) {
            for e in rd.flatten() {
                let p = e.path();
                let name = e.file_name().to_string_lossy().into_owned();
                if name == "downloads" {
                    if downloads {
                        let _ = std::fs::remove_dir_all(&p);
                    }
                } else if name == "samples" || name == "strips" {
                    let _ = std::fs::remove_dir_all(&p);
                } else if name.starts_with("proxy-") {
                    let _ = std::fs::remove_file(&p);
                }
            }
        }
        Ok(())
    })
    .await
}

/// The running sample encode (a new one replaces it) and the sample files
/// this process wrote, newest last.
#[derive(Default)]
struct Samples {
    running: Mutex<Option<Arc<Cancel>>>,
    files: Mutex<Vec<std::path::PathBuf>>,
}

/// Runs blocking work (ffprobe, ffmpeg, yt-dlp) off the main thread and the async workers.
/// Installed fonts for the caption font list; read once, then kept.
#[tauri::command]
async fn list_fonts() -> Result<Vec<comfywebm_engine::fonts::FontFace>, String> {
    static FONTS: std::sync::OnceLock<Vec<comfywebm_engine::fonts::FontFace>> = std::sync::OnceLock::new();
    blocking(|| Ok(FONTS.get_or_init(comfywebm_engine::fonts::list_fonts).clone())).await
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    // error text goes to the UI, where it can be copied: no sign-in tokens from links in it
    match tauri::async_runtime::spawn_blocking(f).await {
        Ok(r) => r.map_err(|e| comfywebm_engine::ytdl::redact_urls(&e)),
        Err(e) => Err(e.to_string()),
    }
}

fn run_err(e: RunError) -> String {
    match e {
        RunError::Canceled => "Canceled".into(),
        RunError::Failed(s) => comfywebm_engine::ytdl::redact_urls(&s),
    }
}

#[tauri::command]
async fn tools_status(app: AppHandle) -> Result<ToolsStatus, String> {
    blocking(move || Ok(app.state::<AppState>().tools().1)).await
}

#[tauri::command]
async fn tools_rescan(app: AppHandle) -> Result<ToolsStatus, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        state.forget_tools();
        Ok(state.tools().1)
    })
    .await
}

/// Settings > Tools > Stabilization > Test: how much of a known shake `method` removes.
#[tauri::command]
async fn stab_test(app: AppHandle, method: StabMethod) -> Result<stab::StabTest, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ffmpeg = state.ffmpeg()?;
        let gyro = state.gyro();
        stab::self_test(&ffmpeg, method, &state.cache_dir.join("stabtest"), gyro.as_ref().map(|g| g.gyroflow.as_path()))
    })
    .await
}

/// Settings > Tools > Tracking > Test: a textured square moved along a known
/// path over a moving background (4 s, 1280x720, 30 fps), followed by `method`
/// ("builtin", "vittrack" or "sam2") from its box on the first frame.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TrackTest {
    method: String,
    seconds: f64,
    frames: usize,
    /// how far the tracked centre was from the square's, in pixels of the 1280x720 clip
    mean_px: f64,
    max_px: f64,
}

#[tauri::command]
async fn track_test(app: AppHandle, method: String) -> Result<TrackTest, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ffmpeg = state.ffmpeg()?;
        let dir = state.cache_dir.join("tracktest");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let clip = dir.join("move.mp4");
        // the square's top-left corner at time t (it is 120 px)
        const X: &str = "100+900*(0.5-0.5*cos(t*PI/4))";
        const Y: &str = "300+150*sin(t*1.3)";
        if !clip.is_file() {
            let mut cmd = comfywebm_engine::tools::command(&ffmpeg);
            cmd.args(["-hide_banner", "-v", "error", "-y", "-f", "lavfi", "-i", "gradients=s=1280x720:r=30:d=4:speed=0.02", "-f", "lavfi", "-i", "testsrc=s=120x120:r=30:d=4"])
                .args(["-filter_complex", &format!("[0][1]overlay=x='{X}':y='{Y}'"), "-c:v", "libx264", "-crf", "18", "-g", "30", "-pix_fmt", "yuv420p"])
                .arg(&clip);
            let out = comfywebm_engine::tools::output_within(cmd, std::time::Duration::from_secs(120), "Making the test clip")?;
            if !out.status.success() {
                return Err(format!("ffmpeg could not make the test clip: {}", String::from_utf8_lossy(&out.stderr).trim()));
            }
        }
        let path = clip.to_string_lossy().into_owned();
        let info = state.media(&path)?;
        let rect = comfywebm_engine::Rect { x: 100, y: 300, w: 120, h: 120 };
        let py = install::py_tracker(&app.state::<install::ToolsDir>().0, &method);
        if method != "builtin" && py.is_none() {
            return Err(format!("{method} is not installed."));
        }
        let t0 = std::time::Instant::now();
        let pts = strip_job(&app, "tracktest", |c| match &py {
            Some(t) => comfywebm_engine::pytrack::run(&ffmpeg, &info, 0.0, 4.0, rect, t, c, |_| {}, |_| {}),
            None => track::run(&ffmpeg, &info, 0.0, 4.0, rect, c, |_| {}),
        })?;
        let seconds = t0.elapsed().as_secs_f64();
        let err: Vec<f64> = pts
            .iter()
            .map(|p| {
                let t = p.t;
                let x = 100.0 + 900.0 * (0.5 - 0.5 * (t * std::f64::consts::PI / 4.0).cos()) + 60.0;
                let y = 300.0 + 150.0 * (t * 1.3).sin() + 60.0;
                ((p.x - x).powi(2) + (p.y - y).powi(2)).sqrt()
            })
            .collect();
        if err.is_empty() {
            return Err("The tracker returned nothing.".into());
        }
        Ok(TrackTest {
            method,
            seconds,
            frames: pts.len(),
            mean_px: err.iter().sum::<f64>() / err.len() as f64,
            max_px: err.iter().cloned().fold(0.0, f64::max),
        })
    })
    .await
}

/// First command-line argument, if it is an existing file.
#[tauri::command]
fn initial_file() -> Option<String> {
    let arg = std::env::args_os().nth(1)?;
    let p = std::path::Path::new(&arg);
    if !p.is_file() {
        return None;
    }
    let abs = std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    Some(abs.to_string_lossy().into_owned())
}

/// Opens a folder, or a media file in its default program. The webview has no `open-path`
/// permission (opening an executable runs it), so the only way it opens a path is this command.
#[tauri::command]
fn open_item(app: AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    const MEDIA: [&str; 14] =
        ["webm", "mp4", "mkv", "mov", "gif", "webp", "opus", "mp3", "m4a", "ogg", "png", "jpg", "jpeg", "avi"];
    let p = std::path::Path::new(&path);
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    // a macOS .app bundle is a folder, and opening it starts the program; the app's own config
    // folder (com.comfywebm.app) is a plain folder with that ending, so only a real bundle is refused
    let named_app = p.is_dir() && ext == "app";
    let bundle = named_app && p.join("Contents").join("Info.plist").is_file();
    if !(p.is_dir() && !bundle || p.is_file() && MEDIA.contains(&ext.as_str())) {
        return Err(format!("Not opened: {path} is not a folder or a media file"));
    }
    // macOS `open` treats any folder named *.app as a program; Finder shows it as a folder
    let with = if cfg!(target_os = "macos") && named_app { Some("Finder") } else { None };
    app.opener().open_path(&path, with).map_err(|e| e.to_string())
}

#[tauri::command]
async fn probe(app: AppHandle, path: String) -> Result<MediaInfo, String> {
    blocking(move || {
        let info = app.state::<AppState>().probe(&path)?;
        // the player reads the file through the asset protocol, whose static scope holds only the
        // app's cache; a file ffprobe reads as media is added here (dialogs and drops add their own)
        let _ = app.asset_protocol_scope().allow_file(&path);
        Ok(info)
    })
    .await
}

#[derive(Clone, Serialize)]
struct ProxyProgress {
    path: String,
    fraction: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProxyResult {
    path: String,
    /// the streams were copied into an MP4 (full resolution); false = a 480p H.264 transcode
    remuxed: bool,
}

/// A preview copy the webview can play. With `remux` (the first try) the
/// streams are copied into an MP4 when the webview can decode them; else, or
/// when the copy did not play either, a 480p H.264 transcode.
#[tauri::command]
async fn make_proxy(app: AppHandle, path: String, remux: Option<bool>) -> Result<ProxyResult, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ffmpeg = state.ffmpeg()?;
        let info = state.media(&path).ok();
        let duration = info.as_ref().map(|i| i.duration).unwrap_or(0.0);
        let mut last = Instant::now() - Duration::from_secs(1);
        let mut progress = |fraction: f64| {
            if fraction >= 1.0 || last.elapsed() >= Duration::from_millis(200) {
                last = Instant::now();
                let _ = app.emit("proxy-progress", ProxyProgress { path: path.clone(), fraction });
            }
        };
        // one preview copy at a time: a new one (another file) stops the old
        strip_job(&app, "proxy", |cancel| {
            if let Some(i) = info.as_ref().filter(|i| remux.unwrap_or(true) && proxy::can_remux(i)) {
                if let Ok(out) = proxy::make_remux(&ffmpeg, i, &state.cache_dir, cancel, &mut progress) {
                    return Ok(ProxyResult { path: out.to_string_lossy().into_owned(), remuxed: true });
                }
                if cancel.is_canceled() {
                    return Err(RunError::Canceled);
                }
            }
            let out = proxy::make_proxy(&ffmpeg, &path, &state.cache_dir, duration, cancel, &mut progress)?;
            Ok(ProxyResult { path: out.to_string_lossy().into_owned(), remuxed: false })
        })
    })
    .await
}

#[tauri::command]
async fn plan(app: AppHandle, spec: EncodeSpec) -> Result<PlanInfo, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let info = state.source(&spec)?;
        // the player shows the logo and the picture of a sound file through the asset
        // protocol; only image files are added
        for path in spec.overlay.as_ref().map(|o| &o.path).into_iter().chain(spec.cover.as_ref()) {
            let p = std::path::Path::new(path);
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
            if matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "bmp") && p.is_file() {
                let _ = app.asset_protocol_scope().allow_file(p);
            }
        }
        // a caption font file that is not installed is previewed through it too
        if let Some(f) = spec.caption.as_ref().and_then(|c| c.font.as_ref()) {
            let p = std::path::Path::new(f);
            if comfywebm_engine::fonts::is_font_file(p) && p.is_file() {
                let _ = app.asset_protocol_scope().allow_file(p);
            }
        }
        let settings = state.settings();
        let (_, st) = state.tools();
        let zscale = st.filters.zscale;
        // first build: output height for the name template
        let sources = state.sources(&spec)?;
        let blank = plan::Opts { display: true, zscale, sources: Some(&sources), ..plan::Opts::new("", "") };
        let height = plan::build(&spec, &info, &blank)?.out_height;
        let out = naming::output_path(&spec, &info, height, state.output_dir().as_deref(), &settings.name_template);
        let out = out.to_string_lossy().into_owned();
        let passlog = std::env::temp_dir().join("comfywebm-pass").to_string_lossy().into_owned();
        let opts = plan::Opts { display: true, zscale, sources: Some(&sources), ..plan::Opts::new(&out, &passlog) };
        let mut info = plan::build(&spec, &info, &opts)?.info();
        info.output = Some(out.clone());
        if st.ffmpeg.is_some() {
            let e = &st.encoders;
            let (have, name) = match spec.codec {
                Codec::Vp9 => (e.vp9, "libvpx-vp9"),
                Codec::Vp8 => (e.vp8, "libvpx"),
                Codec::Av1 => (e.av1, "libsvtav1"),
                Codec::H264 => (e.h264, "libx264"),
                Codec::Hevc => (e.hevc, "libx265"),
                Codec::Gif => (e.gif, "gif"),
                Codec::Webp => (e.webp, "libwebp_anim"),
                Codec::Opus => (e.opus, "libopus"),
                Codec::Mp3 => (e.mp3, "libmp3lame"),
                Codec::Aac => (e.aac, "aac"),
            };
            if !have {
                info.warnings.push(format!("This ffmpeg has no {name} encoder."));
            }
            if spec.audio.is_some() && spec.container != Container::Audio {
                let (have, name) = match (spec.container, spec.codec) {
                    (Container::Mp4, _) => (e.aac, "aac"),
                    (_, Codec::Vp8) => (e.vorbis, "libvorbis"),
                    _ => (e.opus, "libopus"),
                };
                if !have {
                    info.warnings.push(format!("This ffmpeg has no {name} encoder."));
                }
            }
            if spec.subs.is_some() && !st.filters.subtitles {
                info.warnings.push("This ffmpeg has no subtitles filter, so subtitles cannot be burned in.".into());
            }
        }
        Ok(info)
    })
    .await
}

#[tauri::command]
fn queue_list(state: State<AppState>) -> Vec<Job> {
    state.queue.list()
}

/// Fixes the output folder of a job being queued, so changing the setting
/// later does not move it ("" = beside the source).
fn pin_output_dir(state: &AppState, mut spec: EncodeSpec) -> EncodeSpec {
    if spec.output_dir.is_none() {
        spec.output_dir = Some(state.output_dir().unwrap_or_default());
    }
    spec
}

#[tauri::command]
fn queue_add(app: AppHandle, state: State<AppState>, spec: EncodeSpec, start: bool) -> Job {
    let j = state.queue.add(pin_output_dir(&state, spec), start);
    queue::emit_state(&app, &state.queue);
    j
}

#[tauri::command]
fn queue_add_many(app: AppHandle, state: State<AppState>, specs: Vec<EncodeSpec>, start: bool) -> Vec<Job> {
    let specs = specs.into_iter().map(|s| pin_output_dir(&state, s)).collect();
    let j = state.queue.add_many(specs, start);
    queue::emit_state(&app, &state.queue);
    j
}

#[tauri::command]
fn queue_start(app: AppHandle, state: State<AppState>) {
    state.queue.start();
    queue::emit_state(&app, &state.queue);
}

/// Stop after the running job.
#[tauri::command]
fn queue_pause(app: AppHandle, state: State<AppState>) {
    state.queue.pause();
    queue::emit_state(&app, &state.queue);
}

#[tauri::command]
fn queue_state(state: State<AppState>) -> queue::QueueState {
    state.queue.state()
}

/// A finished, failed or canceled job goes back to pending at the end of the list.
#[tauri::command]
fn queue_retry(state: State<AppState>, id: u64) -> Result<Job, String> {
    state.queue.retry(id)
}

/// Removes every job that has not started; returns the new list.
#[tauri::command]
fn queue_remove_waiting(state: State<AppState>) -> Vec<Job> {
    state.queue.remove_waiting()
}

/// Moves a job to position `to`; returns the new list.
#[tauri::command]
fn queue_move(state: State<AppState>, id: u64, to: usize) -> Result<Vec<Job>, String> {
    state.queue.move_to(id, to)
}

#[tauri::command]
fn queue_cancel(state: State<AppState>, id: u64) -> Result<(), String> {
    state.queue.cancel(id)
}

#[tauri::command]
fn queue_remove(state: State<AppState>, id: u64) -> Result<(), String> {
    state.queue.remove(id)
}

#[tauri::command]
fn settings_get(state: State<AppState>) -> Settings {
    state.settings()
}

#[tauri::command]
fn settings_set(state: State<AppState>, settings: Settings) -> Result<(), String> {
    state.save_settings(settings)
}

#[tauri::command]
async fn url_info(app: AppHandle, url: String) -> Result<UrlInfo, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ytdlp = state.ytdlp()?;
        ytdl::url_info(&ytdlp, &url, &state.ytdlp_extra())
    })
    .await
}

#[tauri::command]
/// `keep`: "Download only". The file goes to the keep folder (Settings, else
/// the user's Downloads folder) in its own container where one fits, instead
/// of an MKV in the download folder.
async fn url_download(app: AppHandle, url: String, max_height: Option<u32>, section: Option<Segment>, keep: Option<bool>) -> Result<String, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ytdlp = state.ytdlp()?;
        let ffmpeg = state.ffmpeg()?;
        let keep = keep.unwrap_or(false);
        let dir = if keep {
            match state.settings().keep_dir.map(|d| d.trim().to_string()).filter(|d| !d.is_empty()) {
                Some(d) => std::path::PathBuf::from(d),
                None => app.path().download_dir().map_err(|e| format!("Cannot find the Downloads folder: {e}. Set one in Settings."))?,
            }
        } else {
            state.download_dir()
        };
        let cancel = Arc::new(Cancel::new());
        let downloads = app.state::<Downloads>();
        {
            let mut map = downloads.0.lock().unwrap();
            if map.contains_key(&url) {
                return Err("This link is already downloading.".into());
            }
            map.insert(url.clone(), cancel.clone());
        }
        let res = ytdl::download(
            &ytdlp,
            &ffmpeg,
            &url,
            &dir,
            max_height,
            section,
            if keep { "mp4/webm/mkv" } else { "mkv" },
            &state.ytdlp_extra(),
            &cancel,
            |p| {
                // `url` is the exact string the frontend passed; it filters events by it
                let _ = app.emit(
                    "download-progress",
                    DownloadProgress { url: url.clone(), fraction: p.fraction, speed: p.speed, eta: p.eta, stage: p.stage.into() },
                );
            },
        );
        downloads.0.lock().unwrap().remove(&url);
        Ok(res.map_err(run_err)?.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
fn url_cancel(downloads: State<Downloads>, url: String) {
    if let Some(c) = downloads.0.lock().unwrap().get(&url) {
        c.cancel();
    }
}

#[tauri::command]
async fn export_frame(app: AppHandle, path: String, time: f64, crop: Option<Crop>) -> Result<String, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ffmpeg = state.ffmpeg()?;
        let info = state.media(&path)?;
        let out = naming::frame_path(&path, time, state.output_dir().as_deref());
        let out = run::export_frame(&ffmpeg, &info, time, crop, &out, state.zscale())?;
        Ok(out.to_string_lossy().into_owned())
    })
    .await
}

/// Black bars of the source as a crop in display pixels; null = none found.
#[tauri::command]
async fn detect_crop(app: AppHandle, path: String) -> Result<Option<Crop>, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ffmpeg = state.ffmpeg()?;
        let info = state.media(&path)?;
        run::detect_crop(&ffmpeg, &info)
    })
    .await
}

/// Advanced > Adjustments > Auto: white balance (by `method`, Combined when not given),
/// levels and exposure measured on frames of the ranges (source seconds; none = the whole file).
#[tauri::command]
async fn auto_color(
    app: AppHandle,
    path: String,
    segments: Vec<(f64, f64)>,
    method: Option<comfywebm_engine::wb::WbMethod>,
) -> Result<comfywebm_engine::autocolor::AutoColor, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ffmpeg = state.ffmpeg()?;
        let info = state.media(&path)?;
        comfywebm_engine::autocolor::auto_color(&ffmpeg, &info, &segments, method.unwrap_or(comfywebm_engine::wb::WbMethod::Combined))
    })
    .await
}

/// The frame at `time` as the encode sees it (all filters and the output size), as a PNG.
#[tauri::command]
async fn export_frame_processed(app: AppHandle, spec: EncodeSpec, time: f64) -> Result<String, String> {
    blocking(move || {
        let state = app.state::<AppState>();
        let ffmpeg = state.ffmpeg()?;
        let info = state.source(&spec)?;
        // named by the clip the frame is in, like the plain frame
        let (file, at) = comfywebm_engine::clips::file_at(&spec, time);
        let out = naming::frame_path(&file, at, state.output_dir().as_deref());
        let out = run::export_frame_processed(&ffmpeg, &spec, &info, time, &out, state.zscale(), Some(&state.sources(&spec)?))?;
        Ok(out.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
async fn preview_sample(app: AppHandle, spec: EncodeSpec, at: f64, secs: Option<f64>) -> Result<String, String> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    blocking(move || {
        let state = app.state::<AppState>();
        let samples = app.state::<Samples>();
        let ffmpeg = state.ffmpeg()?;
        let info = state.source(&spec)?;
        let sources = state.sources(&spec)?;
        let dir = state.cache_dir.join("samples");
        std::fs::create_dir_all(&dir).map_err(|e| format!("Cannot create {}: {e}", dir.display()))?;
        // a newer sample replaces one still encoding
        let cancel = Arc::new(Cancel::new());
        if let Some(old) = samples.running.lock().unwrap().replace(cancel.clone()) {
            old.cancel();
        }
        let n = COUNTER.fetch_add(1, Ordering::SeqCst);
        let out = dir.join(format!("sample-{}-{n}.{}", std::process::id(), spec.ext()));
        let gyro = state.gyro();
        let rife = install::rife_tool(&app.state::<install::ToolsDir>().0, state.tools().0.ffprobe);
        let res = run::sample(&ffmpeg, &spec, &info, at, &out, state.zscale(), Some(&sources), secs.unwrap_or(run::SAMPLE_SECS), gyro.as_ref(), rife.as_ref(), &cancel);
        {
            let mut r = samples.running.lock().unwrap();
            if r.as_ref().is_some_and(|c| Arc::ptr_eq(c, &cancel)) {
                *r = None;
            }
        }
        res.map_err(run_err)?;
        // keep this process's two newest samples (one may still be playing); others are deleted
        let mut files = samples.files.lock().unwrap();
        files.push(out.clone());
        while files.len() > 2 {
            let _ = std::fs::remove_file(files.remove(0));
        }
        Ok(out.to_string_lossy().into_owned())
    })
    .await
}

/// Stops the sample encode, if one runs.
#[tauri::command]
fn sample_cancel(samples: State<Samples>) {
    if let Some(c) = samples.running.lock().unwrap().take() {
        c.cancel();
    }
}

/// Preset export: the save dialog runs here, so the webview cannot name the file written.
/// Returns the path written, or None when the dialog was canceled.
#[tauri::command]
async fn presets_export(app: AppHandle, presets: Vec<Preset>) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let json = serde_json::to_vec_pretty(&presets).map_err(|e| e.to_string())?;
    let picked = app
        .dialog()
        .file()
        .set_title("Export presets")
        .add_filter("Presets", &["json"])
        .set_file_name("comfywebm-presets.json")
        .blocking_save_file();
    let Some(fp) = picked else { return Ok(None) };
    let path = fp.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, json).map_err(|e| format!("Cannot write {}: {e}", path.display()))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Preset import: the open dialog runs here. Reads a JSON array of presets (or
/// `{ "presets": [...] }`, as in settings.json); entries that are not valid presets are
/// skipped. None when the dialog was canceled.
#[tauri::command]
async fn presets_import(app: AppHandle) -> Result<Option<Vec<Preset>>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = app
        .dialog()
        .file()
        .set_title("Import presets")
        .add_filter("Presets", &["json"])
        .add_filter("All files", &["*"])
        .blocking_pick_file();
    let Some(fp) = picked else { return Ok(None) };
    let path = fp.into_path().map_err(|e| e.to_string())?;
    let path = path.to_string_lossy().into_owned();
    // a presets file is a few KB; anything far larger is not one
    let len = std::fs::metadata(&path).map_err(|e| format!("Cannot read {path}: {e}"))?.len();
    if len > 1024 * 1024 {
        return Err(format!("{path} is larger than 1 MB; it is not a presets file."));
    }
    let bytes = std::fs::read(&path).map_err(|e| format!("Cannot read {path}: {e}"))?;
    let v: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| format!("{path} is not JSON: {e}"))?;
    let list = match v {
        serde_json::Value::Array(a) => a,
        serde_json::Value::Object(mut o) => match o.remove("presets") {
            Some(serde_json::Value::Array(a)) => a,
            _ => Vec::new(),
        },
        _ => Vec::new(),
    };
    let presets: Vec<Preset> = list.into_iter().filter_map(|p| serde_json::from_value(p).ok()).collect();
    if presets.is_empty() {
        return Err(format!("{path} contains no presets."));
    }
    Ok(Some(presets))
}

/// config.toml lists and every preset file.
#[tauri::command]
fn config_get(state: State<AppState>) -> config::ConfigInfo {
    let mut info = state.config.load();
    // reported once: a later reload does not repeat them
    info.errors.extend(std::mem::take(&mut *state.load_errors.lock().unwrap()));
    info
}

/// Writes a preset; `file` replaces that preset file, None makes a new one in saved/.
#[tauri::command]
fn preset_save(state: State<AppState>, preset: Preset, file: Option<String>) -> Result<String, String> {
    state.config.save(&preset, file.as_deref())
}

#[tauri::command]
fn preset_delete(state: State<AppState>, file: String) -> Result<(), String> {
    state.config.delete(&file)
}

/// Writes the platform presets again (files with other names are kept).
#[tauri::command]
fn config_restore_platform(state: State<AppState>) {
    state.config.write_platform();
}

/// The output folder new jobs use (Desktop, the custom folder), or null for beside the source.
#[tauri::command]
fn output_dir(state: State<AppState>) -> Option<String> {
    state.output_dir()
}

const MEDIA_EXT: &[&str] = &[
    "mp4", "mkv", "webm", "mov", "avi", "m4v", "ts", "m2ts", "mts", "flv", "wmv", "mpg", "mpeg", "ogv", "3gp", "gif",
];

/// Video files in a folder (and its subfolders when `recursive`), sorted by path.
/// Runs on a worker thread: a large or network folder must not stop the window.
#[tauri::command]
async fn list_media(dir: String, recursive: bool) -> Result<Vec<String>, String> {
    blocking(move || list_media_sync(&dir, recursive)).await
}

fn list_media_sync(dir: &str, recursive: bool) -> Result<Vec<String>, String> {
    fn walk(dir: &std::path::Path, recursive: bool, depth: u32, out: &mut Vec<String>) -> Result<(), String> {
        let rd = std::fs::read_dir(dir).map_err(|e| format!("Cannot read {}: {e}", dir.display()))?;
        for e in rd.flatten() {
            let p = e.path();
            let ft = e.file_type().map_err(|e| e.to_string())?;
            if ft.is_dir() {
                if recursive && depth < 8 {
                    walk(&p, recursive, depth + 1, out)?;
                }
            } else if p.extension().and_then(|x| x.to_str()).is_some_and(|x| MEDIA_EXT.contains(&x.to_ascii_lowercase().as_str())) {
                out.push(p.to_string_lossy().into_owned());
            }
            if out.len() > 5000 {
                return Err("More than 5000 files; choose a smaller folder.".into());
            }
        }
        Ok(())
    }
    let mut out = Vec::new();
    walk(std::path::Path::new(dir), recursive, 0, &mut out)?;
    out.sort_by_key(|p| p.to_lowercase());
    Ok(out)
}

/// Theme export: the save dialog runs here, so the page never names a path.
/// Returns the path written, or None when the dialog was canceled.
#[tauri::command]
async fn theme_export(app: AppHandle, text: String) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    if text.len() > 256 * 1024 {
        return Err("The theme is too large.".into());
    }
    let picked = app
        .dialog()
        .file()
        .set_title("Export theme")
        .add_filter("comfywebm theme", &["json"])
        .set_file_name("comfywebm-theme.json")
        .blocking_save_file();
    let Some(fp) = picked else { return Ok(None) };
    let path = fp.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, text).map_err(|e| format!("Cannot write {}: {e}", path.display()))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Theme import: the open dialog runs here. Returns the file's text (at most
/// 256 KB), or None when the dialog was canceled.
#[tauri::command]
async fn theme_import(app: AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = app.dialog().file().set_title("Import theme").add_filter("comfywebm theme", &["json"]).blocking_pick_file();
    let Some(fp) = picked else { return Ok(None) };
    let path = fp.into_path().map_err(|e| e.to_string())?;
    let len = std::fs::metadata(&path).map_err(|e| format!("Cannot read {}: {e}", path.display()))?.len();
    if len > 256 * 1024 {
        return Err(format!("{} is larger than 256 KB; it is not a theme file.", path.display()));
    }
    std::fs::read_to_string(&path).map(Some).map_err(|e| format!("Cannot read {}: {e}", path.display()))
}

/// Settings export: settings.json's fields (without the presets, which have their own
/// export) plus the page's appearance values (`look`: theme, interface size, ...), in one
/// JSON file. The save dialog runs here. None when it was canceled.
#[tauri::command]
async fn settings_export(app: AppHandle, look: serde_json::Value) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    if look.to_string().len() > 256 * 1024 {
        return Err("The appearance settings are too large.".into());
    }
    let mut settings = app.state::<AppState>().settings();
    settings.presets.clear();
    let json = serde_json::to_vec_pretty(&serde_json::json!({ "comfywebmSettings": 1, "settings": settings, "look": look }))
        .map_err(|e| e.to_string())?;
    let picked = app
        .dialog()
        .file()
        .set_title("Export settings")
        .add_filter("comfywebm settings", &["json"])
        .set_file_name("comfywebm-settings.json")
        .blocking_save_file();
    let Some(fp) = picked else { return Ok(None) };
    let path = fp.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, json).map_err(|e| format!("Cannot write {}: {e}", path.display()))?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[derive(Serialize)]
struct ImportedSettings {
    path: String,
    settings: Settings,
    look: serde_json::Value,
}

/// Settings import: the open dialog runs here. The file's settings are saved to
/// settings.json at once (presets and the last chosen preset stay as they are); its
/// appearance values are returned for the page to apply. None when canceled.
#[tauri::command]
async fn settings_import(app: AppHandle) -> Result<Option<ImportedSettings>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = app
        .dialog()
        .file()
        .set_title("Import settings")
        .add_filter("comfywebm settings", &["json"])
        .add_filter("All files", &["*"])
        .blocking_pick_file();
    let Some(fp) = picked else { return Ok(None) };
    let path = fp.into_path().map_err(|e| e.to_string())?;
    let shown = path.display().to_string();
    let len = std::fs::metadata(&path).map_err(|e| format!("Cannot read {shown}: {e}"))?.len();
    if len > 1024 * 1024 {
        return Err(format!("{shown} is larger than 1 MB; it is not a settings file."));
    }
    let bytes = std::fs::read(&path).map_err(|e| format!("Cannot read {shown}: {e}"))?;
    let mut v: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| format!("{shown} is not JSON: {e}"))?;
    // an export file, or a settings.json copied from another computer
    let (settings, look) = if v.get("comfywebmSettings").is_some() {
        (v.get_mut("settings").map(serde_json::Value::take).unwrap_or_default(), v.get_mut("look").map(serde_json::Value::take).unwrap_or_default())
    } else if v.get("nameTemplate").is_some() || v.get("ffmpegPath").is_some() {
        (v, serde_json::Value::Null)
    } else {
        return Err(format!("{shown} is not a comfywebm settings file."));
    };
    let mut settings: Settings = serde_json::from_value(settings).map_err(|e| format!("{shown}: the settings could not be read ({e})."))?;
    let state = app.state::<AppState>();
    let cur = state.settings();
    settings.presets = cur.presets;
    settings.last_preset = cur.last_preset;
    state.save_settings(settings.clone())?;
    Ok(Some(ImportedSettings { path: shown, settings, look }))
}

/// Shows settings.json in the file manager ("folder") or opens it in the program
/// set for .json files ("editor"; Notepad when none is set on Windows). The file
/// is written first when it does not exist yet.
#[tauri::command]
fn settings_open(app: AppHandle, target: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let state = app.state::<AppState>();
    let path = state.settings_path.clone();
    if !path.is_file() {
        state.save_settings(state.settings())?;
    }
    if target == "folder" {
        return app.opener().reveal_item_in_dir(&path).map_err(|e| e.to_string());
    }
    let shown = path.to_string_lossy().into_owned();
    match app.opener().open_path(&shown, None::<&str>) {
        Ok(()) => Ok(()),
        Err(e) if cfg!(windows) => std::process::Command::new("notepad.exe")
            .arg(&path)
            .spawn()
            .map(|_| ())
            .map_err(|e2| format!("Cannot open {shown}: {e}; Notepad: {e2}")),
        Err(e) => Err(format!("Cannot open {shown}: {e}")),
    }
}

/// Portable mode: a file named `portable` beside the executable (the portable
/// zip has one). Everything the app keeps then lives in `data` beside it:
/// `data/config` (settings, presets, queue), `data/cache` and `data/webview`
/// (the webview's own storage: remembered options, theme, recent files).
fn portable_dir() -> Option<std::path::PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    dir.join("portable").is_file().then(|| dir.join("data"))
}

/// How this copy gets updates: "self" (the updater installs them: the Windows
/// installer, macOS, a Linux AppImage, which the AppImage runtime marks with
/// APPIMAGE), "package" (a Linux .deb or .rpm) or "portable" (the Windows
/// portable zip). The last two get a link to the release page instead.
#[tauri::command]
fn update_mode() -> &'static str {
    if portable_dir().is_some() {
        "portable"
    } else if cfg!(target_os = "linux") && std::env::var_os("APPIMAGE").is_none() {
        "package"
    } else {
        "self"
    }
}

/// Reads settings.json again after it was edited outside the app.
#[tauri::command]
fn settings_reload(state: State<AppState>) -> Result<Settings, String> {
    state.reload_settings()
}

/// Preview proxies and timeline pictures above this total are deleted at
/// start, oldest first. Downloads and samples are not counted.
const CACHE_LIMIT: u64 = 4 << 30;

fn trim_cache(dir: &std::path::Path) {
    let mut files: Vec<(std::time::SystemTime, u64, std::path::PathBuf)> = Vec::new();
    let mut collect = |d: &std::path::Path, f: &dyn Fn(&str) -> bool| {
        if let Ok(rd) = std::fs::read_dir(d) {
            for e in rd.flatten() {
                let name = e.file_name().to_string_lossy().into_owned();
                if let (true, Ok(m)) = (f(&name), e.metadata()) {
                    if m.is_file() {
                        files.push((m.modified().or_else(|_| m.accessed()).unwrap_or(std::time::UNIX_EPOCH), m.len(), e.path()));
                    }
                }
            }
        }
    };
    collect(dir, &|n| n.starts_with("proxy-"));
    collect(&dir.join("strips"), &|_| true);
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    if total <= CACHE_LIMIT {
        return;
    }
    files.sort_by_key(|f| f.0);
    for (_, len, p) in files {
        if total <= CACHE_LIMIT {
            break;
        }
        if std::fs::remove_file(&p).is_ok() {
            total -= len;
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let portable = portable_dir();
    if let Some(d) = &portable {
        // read by WebView2 when it starts; overrides its default folder in %LOCALAPPDATA%
        std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", d.join("webview"));
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        // the right-click menu's Paste (WebView2 asks for permission before navigator.clipboard.readText)
        .plugin(tauri_plugin_clipboard_manager::init())
        // in-app updates: latest.json on the GitHub release, installers signed with the updater key
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(Downloads::default())
        .manage(Samples::default())
        .manage(Strips::default())
        .manage(install::Installs::default())
        .setup(move |app| {
            let (config_dir, cache_dir) = match &portable {
                Some(d) => {
                    let cache = d.join("cache");
                    std::fs::create_dir_all(&cache)?;
                    // the asset scope in tauri.conf.json names $APPCACHE; the portable cache is elsewhere
                    let _ = app.asset_protocol_scope().allow_directory(&cache, true);
                    (d.join("config"), cache)
                }
                None => (app.path().app_config_dir()?, app.path().app_cache_dir()?),
            };
            if let Some(win) = app.get_webview_window("main") {
                winstate::install(&win, config_dir.join("window.json"));
            }
            // tools installed from Settings: not in the cache (Clear cache must not remove them)
            let tools_dir = match &portable {
                Some(d) => d.join("tools"),
                None => app.path().app_local_data_dir()?.join("tools"),
            };
            app.manage(install::ToolsDir(tools_dir));
            let desktop = app.path().desktop_dir().ok();
            trim_cache(&cache_dir);
            app.manage(AppState::new(config_dir, cache_dir, desktop));
            queue::spawn_worker(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            tools_status,
            tools_rescan,
            stab_test,
            track_test,
            track_points,
            track_face,
            install::tool_install,
            install::tool_install_cancel,
            install::tool_installed,
            install::tool_remove,
            initial_file,
            open_item,
            probe,
            cover_picture,
            make_proxy,
            plan,
            queue_list,
            queue_add,
            queue_add_many,
            queue_start,
            queue_pause,
            queue_state,
            queue_retry,
            queue_move,
            queue_remove_waiting,
            sample_cancel,
            export_frame_processed,
            detect_crop,
            auto_color,
            timeline_thumbs,
            timeline_wave,
            scene_cuts,
            quality_check,
            track_box,
            track_cancel,
            poster,
            proxy_cancel,
            cache_info,
            list_fonts,
            cache_clear,
            queue_cancel,
            queue_remove,
            settings_get,
            settings_set,
            url_info,
            url_download,
            url_cancel,
            export_frame,
            preview_sample,
            presets_export,
            presets_import,
            config_get,
            preset_save,
            preset_delete,
            config_restore_platform,
            output_dir,
            list_media,
            theme_export,
            theme_import,
            settings_export,
            settings_import,
            settings_open,
            settings_reload,
            update_mode,
        ])
        .build(tauri::generate_context!())
        .expect("error while building comfywebm")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // no ffmpeg or yt-dlp may outlive the app
                if let Some(state) = app.try_state::<AppState>() {
                    state.queue.shutdown();
                }
                for c in app.state::<Downloads>().0.lock().unwrap().values() {
                    c.cancel();
                }
                for c in app.state::<Strips>().0.lock().unwrap().values() {
                    c.cancel();
                }
                let samples = app.state::<Samples>();
                if let Some(c) = samples.running.lock().unwrap().take() {
                    c.cancel();
                }
                for f in samples.files.lock().unwrap().drain(..) {
                    let _ = std::fs::remove_file(f);
                }
            }
        });
}
