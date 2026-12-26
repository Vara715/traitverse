mod security;

use security::AppPlatform;
use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{Manager, WebviewWindowBuilder};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let platform = AppPlatform::current();
    let is_dev = tauri::is_dev();

    tauri::Builder::default()
        .setup(move |app| {
            let main_config = app
                .config()
                .app
                .windows
                .iter()
                .find(|window| window.label == "main")
                .ok_or("Missing required main window configuration")?;

            WebviewWindowBuilder::from_config(app.handle(), main_config)?
                // Serve local assets from https://tauri.localhost on Windows.
                .use_https_scheme(true)
                // Inform the local UI without enabling global Tauri or exposing IPC.
                .initialization_script(
                    "Object.defineProperty(window, '__TRAITVERSE_DESKTOP__', {value:true})",
                )
                // Isolate remote content: block all external navigations and schemes.
                .on_navigation(move |url| {
                    security::is_allowed_navigation(url.as_str(), platform, is_dev)
                })
                // Deny window.open / target="_blank" popups inside the desktop shell.
                .on_new_window(|_url, _features| NewWindowResponse::Deny)
                // Allow only same-origin blob exports with sanitized JSON, CSV, WebM or MP4 names
                // resolved inside the OS Downloads directory without overwriting files.
                .on_download(move |webview, event| match event {
                    DownloadEvent::Requested { url, destination } => {
                        if !security::is_allowed_download_url(url.as_str(), platform, is_dev) {
                            return false;
                        }
                        let Ok(download_dir) = webview.app_handle().path().download_dir() else {
                            return false;
                        };
                        match security::resolve_safe_download_destination(
                            &download_dir,
                            destination.as_path(),
                        ) {
                            Some(safe_path) => {
                                *destination = safe_path;
                                true
                            }
                            None => false,
                        }
                    }
                    DownloadEvent::Finished { .. } => true,
                    _ => false,
                })
                .build()?;

            Ok(())
        })
        // Zero custom IPC commands and zero Tauri plugins are exposed to the webview.
        .run(tauri::generate_context!())
        .expect("error while running Traitverse desktop application");
}
