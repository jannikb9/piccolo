//! Updates from GitHub releases. scripts/release.sh attaches a signed `Piccolo.app.tar.gz` and a
//! `latest.json` to each release; the app checks the latest release's `latest.json`, offers the
//! update with the changelog it carries, then downloads, installs and restarts.
//!
//! Downloading and installing are two commands, so the interface has to ask for the restart: when
//! the page is reloaded during a download, that ends without one.

use crate::git::Result;
use serde::Serialize;
use std::sync::Mutex;
use std::time::Duration;
use tauri::ipc::Channel;
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

/// How long the server may send nothing. A slow download may take as long as it needs.
const STALLED: Duration = Duration::from_secs(30);

#[derive(Default)]
pub struct Updates {
    /// The update the last check found, for `download_update`.
    found: Mutex<Option<Update>>,
    /// The downloaded update and its verified bytes. `install_update` takes them out, so they can't
    /// be installed twice.
    downloaded: Mutex<Option<(Update, Vec<u8>)>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableUpdate {
    version: String,
    current_version: String,
    /// CHANGELOG.md as of the new version: `## <version> — <date>` sections, newest first.
    changelog: String,
}

/// The newer version on GitHub, if there is one.
#[tauri::command]
pub async fn check_update(app: AppHandle, updates: State<'_, Updates>) -> Result<Option<AvailableUpdate>> {
    let update = app
        .updater_builder()
        // The download uses these too. Not `.timeout()`: it limits a whole download, however well it's going.
        .configure_client(|client| client.connect_timeout(STALLED).read_timeout(STALLED))
        .build()
        .map_err(describe)?
        .check()
        .await
        .map_err(describe)?;
    let available = update.as_ref().map(|u| AvailableUpdate {
        version: u.version.clone(),
        current_version: u.current_version.clone(),
        changelog: u.body.clone().unwrap_or_default(),
    });
    *updates.found.lock().unwrap() = update;
    Ok(available)
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    downloaded: usize,
    /// `None` when the server doesn't say.
    total: Option<u64>,
}

/// Downloads the update the last check found and verifies its signature, for `install_update`.
#[tauri::command]
pub async fn download_update(updates: State<'_, Updates>, on_progress: Channel<DownloadProgress>) -> Result<()> {
    // A copy, so "Try again" works after a failed download.
    let update = updates.found.lock().unwrap().clone().ok_or("No update to download. Check for updates again.")?;
    let mut downloaded = 0;
    let bytes = update
        .download(
            |chunk, total| {
                downloaded += chunk;
                let _ = on_progress.send(DownloadProgress { downloaded, total });
            },
            || {},
        )
        .await
        .map_err(describe)?;
    *updates.downloaded.lock().unwrap() = Some((update, bytes));
    Ok(())
}

/// Installs the downloaded update, then restarts into it.
#[tauri::command]
pub async fn install_update(app: AppHandle, updates: State<'_, Updates>) -> Result<()> {
    let (update, bytes) =
        updates.downloaded.lock().unwrap().take().ok_or("The update isn't downloaded, or is being installed already.")?;
    update.install(bytes).map_err(describe)?;
    app.restart()
}

fn describe(e: Error) -> String {
    match e {
        Error::Reqwest(e) if e.is_timeout() => "GitHub stopped responding.".into(),
        e => e.to_string(),
    }
}
