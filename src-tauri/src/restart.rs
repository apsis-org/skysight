//! Restarting the app to switch to an installed update.

use std::io;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use tauri::{AppHandle, Manager};

/// Waits for the process `$1` to end (up to about 30 seconds, in case it hangs while quitting), then opens the app `$2`.
/// `-n` starts a new process even when another copy of the app is running, instead of bringing that one to the front.
/// Retries because macOS may take a moment to notice that the old app is gone.
const REOPEN_SCRIPT: &str = r#"
i=0
while [ "$i" -lt 300 ] && kill -0 "$1" 2>/dev/null; do
  sleep 0.1
  i=$((i + 1))
done
for _ in 1 2 3 4 5; do
  /usr/bin/open -n "$2" && exit
  sleep 0.5
done
"#;

/// Restarts the app.
///
/// Tauri's own restart opens the new app while the old one is still running. The Dock then gives the new one a second icon,
/// next to the one the user keeps in the Dock. So quit first, and let a helper process open the app after that.
pub fn restart(app: &AppHandle) {
    let bundle = tauri::process::current_binary(&app.env())
        .ok()
        .and_then(|binary| bundle_path(&binary));
    // Not running from an app bundle (e.g. `tauri dev`), so there is nothing to open.
    let Some(bundle) = bundle else {
        app.request_restart();
        return;
    };
    match reopen_after_exit(&bundle) {
        Ok(()) => app.exit(0),
        Err(e) => {
            eprintln!("Failed to start the restart helper: {e}");
            app.request_restart();
        }
    }
}

/// The `.app` that contains the binary (`<name>.app/Contents/MacOS/<binary>`).
fn bundle_path(binary: &Path) -> Option<PathBuf> {
    let macos = binary.parent()?;
    let bundle = macos.parent()?.parent()?;
    (macos.ends_with("Contents/MacOS") && bundle.extension()? == "app")
        .then(|| bundle.to_path_buf())
}

fn reopen_after_exit(bundle: &Path) -> io::Result<()> {
    Command::new("/bin/sh")
        .args(["-c", REOPEN_SCRIPT, "sh"])
        .arg(std::process::id().to_string())
        .arg(bundle)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        // Its own process group, so that it isn't ended together with the app.
        .process_group(0)
        .spawn()
        .map(drop)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_bundle_only_for_a_bundled_binary() {
        assert_eq!(
            bundle_path(Path::new(
                "/Applications/Skysight.app/Contents/MacOS/skysight"
            )),
            Some(PathBuf::from("/Applications/Skysight.app"))
        );
        assert_eq!(bundle_path(Path::new("/src/target/debug/skysight")), None);
        assert_eq!(bundle_path(Path::new("/x/Contents/MacOS/skysight")), None);
        assert_eq!(bundle_path(Path::new("skysight")), None);
    }
}
