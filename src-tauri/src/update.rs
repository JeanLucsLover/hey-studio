// Updates: the installed app asks GitHub for the newest release's latest.json (the address is in tauri.conf.json),
// and if it's newer, the web app shows a bar. "Update now" downloads that release's installer, checks it was signed
// with your key (the public half is built into the app, so nothing else is accepted), and runs it; the installer
// closes the app, installs over it and opens the new version. Your recordings and mods are kept (they live in the
// app's data folder, not where the app is installed).

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::{Update, UpdaterExt};

/// The update found by the last check, waiting for "Update now".
#[derive(Default)]
pub struct Pending(Mutex<Option<Update>>);

#[derive(Serialize)]
pub struct Found {
    version: String,
    notes: Option<String>,
}

#[derive(Clone, Serialize)]
struct Progress {
    done: u64,
    total: Option<u64>,
}

/// The newer version on GitHub, or nothing (none newer, offline, or GitHub not answering).
#[tauri::command]
pub async fn update_check(app: AppHandle, pending: State<'_, Pending>) -> Result<Option<Found>, String> {
    let found = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
    let info = found.as_ref().map(|u| Found { version: u.version.clone(), notes: u.body.clone() });
    *pending.0.lock().unwrap() = found;
    Ok(info)
}

/// Download, check the signature and install the update found by update_check. The installer closes the app and
/// reopens it when it's done; "update-progress" events report the download as it goes.
#[tauri::command]
pub async fn update_install(app: AppHandle, pending: State<'_, Pending>) -> Result<(), String> {
    // a copy, so if the download fails (say, the internet drops) "Update now" can simply be pressed again
    let update = pending.0.lock().unwrap().clone().ok_or("No update is waiting. Restart the app to check again.")?;
    let mut done = 0u64;
    update
        .download_and_install(
            |chunk, total| {
                done += chunk as u64;
                let _ = app.emit("update-progress", Progress { done, total });
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    app.restart();
}
