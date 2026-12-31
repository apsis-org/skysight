mod auth;
mod body_edit;
mod cache;
mod commands;
mod config;
mod create;
mod edit;
mod error;
mod github;
mod issue_action;
mod poller;
mod pr_action;
mod restart;
mod updater;
mod view;

use std::sync::Arc;

use tauri_specta::{Builder, ErrorHandlingMode, collect_commands, collect_events};

/// Output path for the frontend types (`src/bindings.ts`).
#[cfg(any(debug_assertions, test))]
const BINDINGS_PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/bindings.ts");

/// Commands callable from the frontend. Types are exported to TypeScript with tauri-specta.
fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        // Return failures as `{ status: "error", error }` instead of throwing, so the frontend can handle each kind.
        .error_handling(ErrorHandlingMode::Result)
        .commands(collect_commands![
            commands::list_sections,
            commands::get_section,
            commands::refresh,
            commands::list_repos,
            commands::get_item_detail,
            commands::render_markdown,
            commands::get_pr_status,
            commands::run_pr_action,
            commands::get_issue_status,
            commands::run_issue_action,
            commands::update_body,
            commands::find_duplicate_candidates,
            commands::set_up_owner,
            commands::save_view,
            commands::delete_view,
            commands::get_filter_choices,
            commands::set_hidden,
            commands::set_poll_interval,
            commands::get_edit_choices,
            commands::edit_item,
            commands::undo_edit,
            commands::get_new_issue_choices,
            commands::create_issue,
            commands::get_status,
            commands::open_url,
            commands::restart_app,
        ])
        .events(collect_events![
            poller::SectionUpdated,
            poller::SectionsChanged,
            poller::StatusChanged,
            poller::EditFailed,
        ])
}

/// Exports the types. Used only in dev builds and tests.
#[cfg(any(debug_assertions, test))]
fn export_bindings(builder: &Builder<tauri::Wry>) {
    builder
        .export(specta_typescript::Typescript::default(), BINDINGS_PATH)
        .expect("Cannot export src/bindings.ts");
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = specta_builder();

    // In dev builds only, re-export the types on every launch.
    #[cfg(debug_assertions)]
    export_bindings(&builder);

    let engine = Arc::new(poller::Engine::new().expect("Failed to initialize the app"));

    let mut app = tauri::Builder::default().plugin(tauri_plugin_opener::init());
    if updater::is_enabled() {
        app = app.plugin(tauri_plugin_updater::Builder::new().build());
    }
    let quitting = Arc::clone(&engine);
    app.manage(Arc::clone(&engine))
        .invoke_handler(builder.invoke_handler())
        .setup(move |app| {
            builder.mount_events(app);
            // Periodic fetching, config file watching, and automatic updates. Closing the window quits the whole app.
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(Arc::clone(&engine).run(handle.clone()));
            tauri::async_runtime::spawn(Arc::clone(&engine).watch_config(handle.clone()));
            tauri::async_runtime::spawn(updater::run(handle, engine));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        // `Exit` also comes for ⌘Q and restarts, which `ExitRequested` doesn't always do.
        .run(move |app, event| {
            if let tauri::RunEvent::Exit = event {
                quitting.finish_edits(app);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Exports the types in `cargo test` too, so `src/bindings.ts` can be updated without launching the app.
    #[test]
    fn export_typescript_bindings() {
        export_bindings(&specta_builder());
    }
}
