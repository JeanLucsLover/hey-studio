// Hey! Studio's desktop side: the app itself is the web app in app/ (run in the system's web view); this adds what a
// browser can't do: real folders and files on disk (your work, under the app's data folder), native Open and Save
// dialogs, and installing a built mod straight into Longshot's mods folder.
//
// Every file command takes an absolute path and refuses anything outside the places the app may touch: its own data
// folder, Longshot's mods folder, and the folders and files you picked in a dialog. Paths with ".." are refused.

mod opus;
mod update;

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

struct Fs {
    roots: Mutex<Vec<PathBuf>>,
    writers: Mutex<HashMap<u32, (File, PathBuf, PathBuf)>>, // id -> (open temp file, final path, temp path)
    next: Mutex<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Paths {
    data: String,
    longshot_mods: String,
    longshot_found: bool,
}

#[derive(Serialize)]
struct Entry {
    name: String,
    kind: &'static str,
}

#[derive(Serialize)]
struct Stat {
    kind: &'static str,
    size: u64,
}

fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    // for testing only: another folder, so a test run never touches your real recordings
    if let Some(d) = std::env::var_os("HEY_STUDIO_DATA") {
        return Ok(PathBuf::from(d));
    }
    Ok(app.path().local_data_dir().map_err(|e| e.to_string())?.join("Hey! Studio"))
}

/// Longshot's mods folder (its default profile).
fn longshot_mods(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let base = app.path().local_data_dir().map_err(|e| e.to_string())?;
    Ok(base.join("Longshot").join("data").join("profiles").join("default").join("mods"))
}

/// The path, if the app may touch it.
fn allowed(fs: &Fs, path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    if !p.is_absolute() || p.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err(format!("Not a usable path: {path}"));
    }
    let roots = fs.roots.lock().unwrap();
    if roots.iter().any(|r| p.starts_with(r)) {
        Ok(p)
    } else {
        Err(format!("Hey! Studio isn't allowed to use {path}"))
    }
}

fn allow(fs: &Fs, p: &Path) {
    fs.roots.lock().unwrap().push(p.to_path_buf());
}

#[tauri::command]
fn app_paths(app: tauri::AppHandle) -> Result<Paths, String> {
    let data = data_dir(&app)?;
    fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    let mods = longshot_mods(&app)?;
    Ok(Paths {
        data: data.to_string_lossy().into(),
        longshot_found: mods.parent().map(|p| p.is_dir()).unwrap_or(false),
        longshot_mods: mods.to_string_lossy().into(),
    })
}

#[tauri::command]
async fn pick_folder(app: tauri::AppHandle, fs: State<'_, Fs>, title: Option<String>) -> Result<Option<String>, String> {
    let mut d = app.dialog().file();
    if let Some(t) = title {
        d = d.set_title(t);
    }
    match d.blocking_pick_folder() {
        Some(f) => {
            let p = f.into_path().map_err(|e| e.to_string())?;
            allow(&fs, &p);
            Ok(Some(p.to_string_lossy().into()))
        }
        None => Ok(None),
    }
}

#[tauri::command]
async fn pick_save(
    app: tauri::AppHandle,
    fs: State<'_, Fs>,
    suggested: String,
    filter: Option<String>,
    ext: Option<String>,
) -> Result<Option<String>, String> {
    let mut d = app.dialog().file().set_file_name(suggested);
    if let (Some(f), Some(e)) = (filter, ext) {
        d = d.add_filter(f, &[e.as_str()]);
    }
    match d.blocking_save_file() {
        Some(f) => {
            let p = f.into_path().map_err(|e| e.to_string())?;
            allow(&fs, &p);
            Ok(Some(p.to_string_lossy().into()))
        }
        None => Ok(None),
    }
}

#[tauri::command]
fn fs_stat(fs: State<'_, Fs>, path: String) -> Result<Stat, String> {
    let p = allowed(&fs, &path)?;
    Ok(match fs::metadata(&p) {
        Ok(m) if m.is_dir() => Stat { kind: "directory", size: 0 },
        Ok(m) => Stat { kind: "file", size: m.len() },
        Err(_) => Stat { kind: "none", size: 0 },
    })
}

#[tauri::command]
fn fs_list(fs: State<'_, Fs>, path: String) -> Result<Vec<Entry>, String> {
    let p = allowed(&fs, &path)?;
    let mut out = vec![];
    for e in fs::read_dir(&p).map_err(|e| e.to_string())? {
        let e = e.map_err(|e| e.to_string())?;
        let name = e.file_name().to_string_lossy().to_string();
        if name.ends_with(".partial") {
            continue; // a file still being written
        }
        let kind = if e.file_type().map(|t| t.is_dir()).unwrap_or(false) { "directory" } else { "file" };
        out.push(Entry { name, kind });
    }
    Ok(out)
}

#[tauri::command]
fn fs_mkdir(fs: State<'_, Fs>, path: String) -> Result<(), String> {
    fs::create_dir_all(allowed(&fs, &path)?).map_err(|e| e.to_string())
}

#[tauri::command]
fn fs_read(fs: State<'_, Fs>, path: String) -> Result<Response, String> {
    let p = allowed(&fs, &path)?;
    Ok(Response::new(fs::read(&p).map_err(|e| format!("{}: {e}", p.display()))?))
}

#[tauri::command]
fn fs_remove(fs: State<'_, Fs>, path: String, recursive: bool) -> Result<(), String> {
    let p = allowed(&fs, &path)?;
    match fs::metadata(&p) {
        Ok(m) if m.is_dir() => {
            if recursive { fs::remove_dir_all(&p) } else { fs::remove_dir(&p) }
                .map_err(|e| format!("Could not remove {}: {}", p.display(), friendly(&e)))
        }
        Ok(_) => fs::remove_file(&p).map_err(|e| format!("Could not remove {}: {}", p.display(), friendly(&e))),
        Err(_) => Err(format!("Not found: {}", p.display())),
    }
}

/// Start writing a file: it goes to "<name>.partial" and replaces the real one only when closed.
#[tauri::command]
fn fs_open(fs: State<'_, Fs>, path: String) -> Result<u32, String> {
    let p = allowed(&fs, &path)?;
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut tmp = p.clone().into_os_string();
    tmp.push(".partial");
    let tmp = PathBuf::from(tmp);
    let f = File::create(&tmp).map_err(|e| format!("{}: {}", p.display(), friendly(&e)))?;
    let mut next = fs.next.lock().unwrap();
    *next += 1;
    fs.writers.lock().unwrap().insert(*next, (f, p, tmp));
    Ok(*next)
}

/// Bytes for a file being written (the request body; the writer's id in the "x-id" header).
#[tauri::command]
fn fs_write(fs: State<'_, Fs>, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(data) = request.body() else { return Err("Expected bytes".into()) };
    let id: u32 = request
        .headers()
        .get("x-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse().ok())
        .ok_or("No writer id")?;
    let mut w = fs.writers.lock().unwrap();
    let (f, _, _) = w.get_mut(&id).ok_or("That file is closed")?;
    f.write_all(data).map_err(|e| e.to_string())
}

/// A whole file in one go (the request body; its path, URI-encoded, in the "x-path" header): written to a temp file,
/// then put in place.
#[tauri::command]
fn fs_write_file(fs: State<'_, Fs>, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(data) = request.body() else { return Err("Expected bytes".into()) };
    let enc = request.headers().get("x-path").and_then(|v| v.to_str().ok()).ok_or("No path")?;
    let path = percent_decode(enc)?;
    let p = allowed(&fs, &path)?;
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let mut tmp = p.clone().into_os_string();
    tmp.push(".partial");
    let tmp = PathBuf::from(tmp);
    let mut f = File::create(&tmp).map_err(|e| format!("{}: {e}", p.display()))?;
    f.write_all(data).map_err(|e| format!("{}: {e}", p.display()))?;
    f.sync_all().map_err(|e| format!("{}: {e}", p.display()))?;
    drop(f);
    put_in_place(&tmp, &p)
}

/// Swap a finished temp file in for the real one in a single step, so a crash or power cut leaves either the old
/// file or the new one, never neither (rename replaces an existing file on Windows too).
fn put_in_place(tmp: &Path, p: &Path) -> Result<(), String> {
    fs::rename(tmp, p).map_err(|e| format!("{}: {}", p.display(), friendly(&e)))
}

/// An OS error in words a person can act on.
fn friendly(e: &std::io::Error) -> String {
    match e.raw_os_error() {
        Some(5) | Some(32) | Some(33) => {
            "it is in use by another program (close the game, Longshot or anything else that has it open, then try again)".into()
        }
        Some(112) | Some(39) => "the disk is full".into(),
        _ => e.to_string(),
    }
}

/// encodeURIComponent, undone.
fn percent_decode(s: &str) -> Result<String, String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let h = std::str::from_utf8(&b[i + 1..i + 3]).map_err(|e| e.to_string())?;
            out.push(u8::from_str_radix(h, 16).map_err(|e| e.to_string())?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|e| e.to_string())
}

#[tauri::command]
fn fs_close(fs: State<'_, Fs>, id: u32) -> Result<(), String> {
    let (f, path, tmp) = fs.writers.lock().unwrap().remove(&id).ok_or("That file is closed")?;
    f.sync_all().map_err(|e| e.to_string())?;
    drop(f);
    put_in_place(&tmp, &path)
}

#[tauri::command]
fn fs_abort(fs: State<'_, Fs>, id: u32) -> Result<(), String> {
    if let Some((f, _, tmp)) = fs.writers.lock().unwrap().remove(&id) {
        drop(f);
        let _ = fs::remove_file(tmp);
    }
    Ok(())
}

/// Show a folder in the system's file manager.
#[tauri::command]
fn reveal(fs: State<'_, Fs>, path: String) -> Result<(), String> {
    let p = allowed(&fs, &path)?;
    #[cfg(target_os = "windows")]
    let program = "explorer";
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(all(unix, not(target_os = "macos")))]
    let program = "xdg-open";
    std::process::Command::new(program).arg(&p).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// Open a web page (the licence, the source code, the issues page) in the system's browser, not inside the app.
/// Only http(s) addresses, so this can never be used to start a program or open a file.
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let ok = (url.starts_with("https://") || url.starts_with("http://"))
        && url.len() < 2048
        && !url.chars().any(|c| c.is_whitespace() || c.is_control() || c == '"' || c == '\'' || c == '<' || c == '>');
    if !ok {
        return Err("Not a web address".into());
    }
    #[cfg(target_os = "windows")]
    let program = "explorer";
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(all(unix, not(target_os = "macos")))]
    let program = "xdg-open";
    std::process::Command::new(program).arg(&url).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

/// The app is its own page, so it may use the microphone: answer WebView2's permission request with "allow"
/// instead of showing a prompt (which would come back whenever the microphone is reopened).
#[cfg(windows)]
fn allow_microphone(app: &tauri::App) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2PermissionRequestedEventArgs, COREWEBVIEW2_PERMISSION_KIND,
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    };
    use webview2_com::PermissionRequestedEventHandler;
    let Some(w) = app.get_webview_window("main") else { return };
    let _ = w.with_webview(|wv| unsafe {
        let Ok(core) = wv.controller().CoreWebView2() else { return };
        let handler = PermissionRequestedEventHandler::create(Box::new(
            |_: Option<ICoreWebView2>, args: Option<ICoreWebView2PermissionRequestedEventArgs>| {
                if let Some(args) = args {
                    let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                    args.PermissionKind(&mut kind)?;
                    if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE {
                        args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                    }
                }
                Ok(())
            },
        ));
        let mut token = 0i64;
        let _ = core.add_PermissionRequested(&handler, &mut token);
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // must come first: a second copy hands over to the open one and quits before doing anything else
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(update::Pending::default())
        .setup(|app| {
            let h = app.handle();
            let roots = vec![data_dir(h)?, longshot_mods(h)?];
            app.manage(Fs { roots: Mutex::new(roots), writers: Mutex::new(HashMap::new()), next: Mutex::new(0) });
            #[cfg(windows)]
            allow_microphone(app);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_paths, pick_folder, pick_save, fs_stat, fs_list, fs_mkdir, fs_read, fs_remove, fs_open, fs_write,
            fs_write_file, fs_close, fs_abort, reveal, open_url, opus::opus_encode,
            opus::opus_version, update::update_check, update::update_install
        ])
        .run(tauri::generate_context!())
        .expect("error while running Hey! Studio");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_save_replaces_the_old_file_in_one_step() {
        let dir = std::env::temp_dir().join(format!("hey-put-in-place-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (p, tmp) = (dir.join("yours.json"), dir.join("yours.json.partial"));
        fs::write(&p, b"old").unwrap();
        fs::write(&tmp, b"new").unwrap();
        put_in_place(&tmp, &p).unwrap();
        assert_eq!(fs::read(&p).unwrap(), b"new");
        assert!(!tmp.exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn os_errors_in_plain_words() {
        assert!(friendly(&std::io::Error::from_raw_os_error(5)).contains("in use"));
        assert!(friendly(&std::io::Error::from_raw_os_error(112)).contains("disk is full"));
    }
}
