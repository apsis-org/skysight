//! Automatic updates.
//!
//! Only the app sold on the website gets them: its build embeds a key (`SKYSIGHT_UPDATE_KEY`) that the update server asks for.
//! An app built from source has no key, so it never contacts the update server.

use std::sync::Arc;
use std::time::{Duration, SystemTime};

use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

use crate::poller::{Engine, TICK, is_due};

/// How often to check for updates, besides on launch.
const CHECK_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
/// Retry interval after a failure (e.g. offline).
const RETRY_INTERVAL: Duration = Duration::from_secs(60 * 60);
/// Time limit for each request, including downloading the update.
const TIMEOUT: Duration = Duration::from_secs(5 * 60);

/// The key embedded at build time. `None` for an app built from source.
fn update_key() -> Option<&'static str> {
    option_env!("SKYSIGHT_UPDATE_KEY").filter(|key| !key.is_empty())
}

/// Whether this build gets automatic updates.
pub fn is_enabled() -> bool {
    update_key().is_some()
}

/// Checks for updates on launch and at a fixed interval, and installs them in the background.
/// The running app keeps the old version until it is restarted, so the UI asks the user to restart.
pub async fn run(app: AppHandle, engine: Arc<Engine>) {
    let Some(key) = update_key() else {
        return;
    };
    let mut last_check = None;
    let mut interval = CHECK_INTERVAL;
    let mut installed: Option<String> = None;
    loop {
        let now = SystemTime::now();
        if is_due(last_check, now, interval) {
            last_check = Some(now);
            interval = match install_update(&app, key, installed.as_deref()).await {
                Ok(version) => {
                    if let Some(version) = version {
                        engine.set_update_ready(&app, version.clone());
                        installed = Some(version);
                    }
                    CHECK_INTERVAL
                }
                // Not something the user can act on, so don't show it; just try again later.
                Err(e) => {
                    eprintln!("Failed to update the app: {e}");
                    RETRY_INTERVAL
                }
            };
        }
        // Wait timing may pause during sleep, so recheck against the wall clock on every TICK.
        tokio::time::sleep(TICK).await;
    }
}

/// Installs the latest version and returns it. `None` if there is nothing newer than the running app and `installed`
/// (the version already installed and waiting for a restart).
async fn install_update(
    app: &AppHandle,
    key: &str,
    installed: Option<&str>,
) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
    let updater = app
        .updater_builder()
        // Sent on both the check and the download.
        .header("Authorization", format!("Bearer {key}"))?
        .timeout(TIMEOUT)
        .build()?;
    let Some(update) = updater.check().await? else {
        return Ok(None);
    };
    if installed == Some(update.version.as_str()) {
        return Ok(None);
    }
    let bytes = update.download(|_, _| {}, || {}).await?;
    let version = update.version.clone();
    tauri::async_runtime::spawn_blocking(move || update.install(bytes)).await??;
    Ok(Some(version))
}
