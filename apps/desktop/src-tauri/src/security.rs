//! Pure-`std` security policy helpers for the Traitverse Tauri 2 shell.
//!
//! Keeping these checks free of external crate dependencies lets them be unit
//! tested directly with `rustc --test` as well as `cargo test`.

use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

/// Upper bound on accepted navigation and blob download URLs.
/// Comfortably exceeds shared `#scenario=v1.` URLs (observed ~2,800 chars)
/// while rejecting pathological inputs.
pub const MAX_URL_BYTES: usize = 65_536;

/// Upper bound on sanitized export filenames (in bytes).
pub const MAX_FILENAME_BYTES: usize = 128;

/// Maximum collision-avoidance suffixes tried before rejecting a download.
const MAX_COLLISION_ATTEMPTS: u32 = 999;

/// Allowed export extensions matching the shared Traitverse web app.
const ALLOWED_EXTENSIONS: &[&str] = &["json", "csv", "webm", "mp4"];

/// Windows reserved DOS device names (case-insensitive, matched before first `.`).
const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppPlatform {
    Linux,
    MacOs,
    Windows,
}

impl AppPlatform {
    pub const fn current() -> Self {
        if cfg!(target_os = "windows") {
            Self::Windows
        } else if cfg!(target_os = "macos") {
            Self::MacOs
        } else {
            Self::Linux
        }
    }

    pub const fn app_origin(self) -> &'static str {
        match self {
            // `useHttpsScheme: true` maps Windows custom protocols to https://tauri.localhost.
            Self::Windows => "https://tauri.localhost",
            Self::Linux | Self::MacOs => "tauri://localhost",
        }
    }
}

fn has_unsafe_url_chars(raw: &str) -> bool {
    raw.bytes()
        .any(|b| b < 0x20 || b == 0x7f || b == b'\\')
}

fn has_path_traversal(path_part: &str) -> bool {
    let lower = path_part.to_ascii_lowercase();
    if lower.contains("%2e%2e") || lower.contains("%2f") || lower.contains("%5c") {
        return true;
    }
    path_part
        .split('/')
        .any(|segment| segment == "..")
}

fn matches_exact_origin(raw_url: &str, expected_origin: &str) -> bool {
    if !raw_url.starts_with(expected_origin) {
        return false;
    }
    let rest = &raw_url[expected_origin.len()..];
    if let Some(first) = rest.as_bytes().first() {
        if !matches!(first, b'/' | b'?' | b'#') {
            return false;
        }
    }
    let path_end = rest.find(['?', '#']).unwrap_or(rest.len());
    let path_part = &rest[..path_end];
    !has_path_traversal(path_part)
}

/// Allow top-level webview navigations strictly to the bundled local app origin
/// (plus the local Vite dev server only when `is_dev` is true).
pub fn is_allowed_navigation(raw_url: &str, platform: AppPlatform, is_dev: bool) -> bool {
    if raw_url.is_empty() || raw_url.len() > MAX_URL_BYTES || has_unsafe_url_chars(raw_url) {
        return false;
    }
    if matches_exact_origin(raw_url, platform.app_origin()) {
        return true;
    }
    if is_dev {
        return matches_exact_origin(raw_url, "http://localhost:5173")
            || matches_exact_origin(raw_url, "http://127.0.0.1:5173");
    }
    false
}

/// Allow file downloads strictly from `blob:` URLs owned by the local app origin.
/// All remote `http://`, `https://`, `file://`, `data:`, and foreign `blob:` URLs are denied.
pub fn is_allowed_download_url(raw_url: &str, platform: AppPlatform, is_dev: bool) -> bool {
    if raw_url.len() > MAX_URL_BYTES || has_unsafe_url_chars(raw_url) {
        return false;
    }
    let Some(inner) = raw_url.strip_prefix("blob:") else {
        return false;
    };
    is_allowed_navigation(inner, platform, is_dev)
}

fn contains_parent_dir_segment(path: &Path) -> bool {
    if path.components().any(|c| matches!(c, Component::ParentDir)) {
        return true;
    }
    // Also check slash/backslash-delimited text for cross-platform traversal strings.
    let text = path.to_string_lossy();
    text.split(['/', '\\']).any(|segment| segment == "..")
}

fn is_windows_reserved_name(stem: &str) -> bool {
    let prefix = stem.split('.').next().unwrap_or(stem);
    let upper = prefix.to_ascii_uppercase();
    WINDOWS_RESERVED_NAMES.contains(&upper.as_str())
}

fn truncate_utf8_bytes(input: &str, max_bytes: usize) -> &str {
    if input.len() <= max_bytes {
        return input;
    }
    let mut end = max_bytes;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    &input[..end]
}

/// Validate and normalize a suggested download filename into a safe basename
/// restricted to Traitverse's export formats (JSON, CSV, WebM, MP4).
pub fn sanitize_download_filename(raw_name: &str) -> Option<String> {
    if raw_name.is_empty() {
        return None;
    }
    if raw_name.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return None;
    }

    let basename = raw_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim_matches(|c: char| c == ' ' || c == '\t')
        .trim_end_matches('.');

    if basename.is_empty() || basename == "." || basename == ".." {
        return None;
    }
    // Reject hidden dotfiles such as `.env` or `.traitverse.json`.
    if basename.starts_with('.') {
        return None;
    }

    let mut cleaned = String::with_capacity(basename.len());
    for ch in basename.chars() {
        if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
            return None;
        }
        if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_') {
            cleaned.push(ch);
        } else if ch.is_whitespace() {
            cleaned.push('-');
        } else {
            return None;
        }
    }

    let trimmed = cleaned.trim_matches(|c: char| c == '-' || c == '.');
    if trimmed.is_empty() || trimmed.starts_with('.') {
        return None;
    }

    let (raw_stem, raw_ext) = trimmed.rsplit_once('.')?;
    let ext = raw_ext.to_ascii_lowercase();
    if !ALLOWED_EXTENSIONS.contains(&ext.as_str()) {
        return None;
    }

    let stem = raw_stem.trim_end_matches(|c: char| c == '.' || c == ' ');
    if stem.is_empty() || stem.starts_with('.') || is_windows_reserved_name(stem) {
        return None;
    }

    let suffix_len = 1 + ext.len(); // dot plus extension
    let max_stem_bytes = MAX_FILENAME_BYTES.checked_sub(suffix_len)?;
    if max_stem_bytes == 0 {
        return None;
    }
    let final_stem = truncate_utf8_bytes(stem, max_stem_bytes).trim_end_matches('.');
    if final_stem.is_empty() || is_windows_reserved_name(final_stem) {
        return None;
    }

    Some(format!("{final_stem}.{ext}"))
}

fn path_slot_available(path: &Path) -> bool {
    match fs::symlink_metadata(path) {
        Ok(_) => false,
        Err(err) => err.kind() == ErrorKind::NotFound,
    }
}

/// Resolve a safe, non-overwriting destination strictly inside `download_dir`.
/// Returns `None` if `download_dir` is invalid, the suggested path attempts traversal,
/// the filename/extension is disallowed, or collision suffixes are exhausted.
pub fn resolve_safe_download_destination(
    download_dir: &Path,
    suggested_path: &Path,
) -> Option<PathBuf> {
    if !download_dir.is_absolute() || contains_parent_dir_segment(suggested_path) {
        return None;
    }
    let canonical_dir = fs::canonicalize(download_dir).ok()?;
    if !fs::metadata(&canonical_dir).ok()?.is_dir() {
        return None;
    }

    let raw_name = suggested_path.to_str()?;
    let safe_name = sanitize_download_filename(raw_name)?;

    let initial = canonical_dir.join(&safe_name);
    if initial.parent() != Some(canonical_dir.as_path()) {
        return None;
    }
    if path_slot_available(&initial) {
        return Some(initial);
    }

    let (stem, ext) = safe_name.rsplit_once('.')?;
    for n in 1..=MAX_COLLISION_ATTEMPTS {
        let suffix = format!("-{n}.{ext}");
        let max_stem_bytes = MAX_FILENAME_BYTES.checked_sub(suffix.len())?;
        let bounded_stem = truncate_utf8_bytes(stem, max_stem_bytes).trim_end_matches('.');
        if bounded_stem.is_empty() || is_windows_reserved_name(bounded_stem) {
            return None;
        }
        let candidate = canonical_dir.join(format!("{bounded_stem}{suffix}"));
        if candidate.parent() != Some(canonical_dir.as_path()) {
            return None;
        }
        if path_slot_available(&candidate) {
            return Some(candidate);
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("clock after epoch")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "traitverse-desktop-sec-{label}-{}-{nanos}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    #[test]
    fn allows_local_app_navigation_per_platform() {
        assert!(is_allowed_navigation(
            "tauri://localhost/index.html",
            AppPlatform::Linux,
            false
        ));
        assert!(is_allowed_navigation(
            "tauri://localhost/index.html#scenario=v1.abc",
            AppPlatform::MacOs,
            false
        ));
        assert!(is_allowed_navigation(
            "https://tauri.localhost/index.html",
            AppPlatform::Windows,
            false
        ));
        assert!(!is_allowed_navigation(
            "http://tauri.localhost/index.html",
            AppPlatform::Windows,
            false
        ));
        assert!(!is_allowed_navigation(
            "https://tauri.localhost/index.html",
            AppPlatform::Linux,
            false
        ));
    }

    #[test]
    fn blocks_remote_spoofed_and_traversal_navigations() {
        let blocked = [
            "",
            "https://example.com/",
            "http://example.com/",
            "https://tauri.localhost.evil.example/",
            "tauri://localhost.evil.example/index.html",
            "tauri://localhost@evil.example/index.html",
            "tauri://localhost:8080/index.html",
            "tauri://localhost/../etc/passwd",
            "tauri://localhost/%2e%2e/secret",
            "tauri://localhost/a%5cb",
            "tauri://localhost/a\\b",
            "file:///etc/passwd",
            "data:text/html,<script>alert(1)</script>",
            "javascript:alert(1)",
            "blob:tauri://localhost/550e8400-e29b-41d4-a716-446655440000",
            "http://localhost:5173/",
            "http://127.0.0.1:5173/",
        ];
        for url in blocked {
            assert!(
                !is_allowed_navigation(url, AppPlatform::Linux, false),
                "expected blocked URL on Linux prod: {url}"
            );
            assert!(
                !is_allowed_navigation(url, AppPlatform::Windows, false),
                "expected blocked URL on Windows prod: {url}"
            );
        }
    }

    #[test]
    fn allows_dev_server_only_in_dev_mode() {
        assert!(is_allowed_navigation(
            "http://localhost:5173/",
            AppPlatform::Linux,
            true
        ));
        assert!(is_allowed_navigation(
            "http://127.0.0.1:5173/assets/index.js",
            AppPlatform::Windows,
            true
        ));
        assert!(!is_allowed_navigation(
            "http://localhost:5174/",
            AppPlatform::Linux,
            true
        ));
    }

    #[test]
    fn allows_long_share_fragment_urls() {
        let hash = "a".repeat(3000);
        let url = format!("tauri://localhost/index.html#scenario=v1.{hash}");
        assert!(is_allowed_navigation(&url, AppPlatform::Linux, false));
    }

    #[test]
    fn allows_only_same_origin_blob_downloads() {
        assert!(is_allowed_download_url(
            "blob:tauri://localhost/550e8400-e29b-41d4-a716-446655440000",
            AppPlatform::Linux,
            false
        ));
        assert!(is_allowed_download_url(
            "blob:https://tauri.localhost/550e8400-e29b-41d4-a716-446655440000",
            AppPlatform::Windows,
            false
        ));
        assert!(is_allowed_download_url(
            "blob:http://localhost:5173/550e8400-e29b-41d4-a716-446655440000",
            AppPlatform::MacOs,
            true
        ));
        assert!(!is_allowed_download_url(
            "blob:http://localhost:5173/550e8400-e29b-41d4-a716-446655440000",
            AppPlatform::MacOs,
            false
        ));
        assert!(!is_allowed_download_url(
            "blob:https://evil.example/550e8400-e29b-41d4-a716-446655440000",
            AppPlatform::Windows,
            false
        ));
        assert!(!is_allowed_download_url(
            "https://evil.example/export.json",
            AppPlatform::Linux,
            false
        ));
        assert!(!is_allowed_download_url(
            "data:application/json,{}",
            AppPlatform::Linux,
            false
        ));
    }

    #[test]
    fn sanitizes_export_filenames_strictly() {
        assert_eq!(
            sanitize_download_filename("/tmp/coop-gate.traitverse.json").as_deref(),
            Some("coop-gate.traitverse.json")
        );
        assert_eq!(
            sanitize_download_filename("C:\\Users\\alice\\Downloads\\run-1.traitverse-replay.json")
                .as_deref(),
            Some("run-1.traitverse-replay.json")
        );
        assert_eq!(
            sanitize_download_filename("experiment results.CSV").as_deref(),
            Some("experiment-results.csv")
        );

        for name in ["session.webm", "session.mp4"] {
            assert_eq!(sanitize_download_filename(name).as_deref(), Some(name));
        }

        let rejected = [
            "",
            ".env",
            ".hidden.json",
            "..",
            "payload.html",
            "installer.exe",
            "script.sh",
            "macro.js",
            "CON.json",
            "lpt1.csv",
            "nul.traitverse.json",
            "bad:name.json",
            "bad\nname.json",
            "noextension",
            "trailing.",
        ];
        for name in rejected {
            assert_eq!(
                sanitize_download_filename(name),
                None,
                "expected filename rejection: {name}"
            );
        }

        let long_name = format!("{}.json", "x".repeat(200));
        let sanitized = sanitize_download_filename(&long_name).expect("truncated name");
        assert!(sanitized.len() <= MAX_FILENAME_BYTES);
        assert!(sanitized.ends_with(".json"));
    }

    #[test]
    fn resolves_non_overwriting_destination_inside_download_dir() {
        let dir = unique_temp_dir("dest");
        let canonical = fs::canonicalize(&dir).expect("canonicalize temp dir");

        let first = resolve_safe_download_destination(&dir, Path::new("/other/export.json"))
            .expect("first path");
        assert_eq!(first, canonical.join("export.json"));
        fs::write(&first, "{}").expect("write first");

        let second = resolve_safe_download_destination(&dir, Path::new("export.json"))
            .expect("second path");
        assert_eq!(second, canonical.join("export-1.json"));

        // Reject traversal strings and relative download directories.
        assert_eq!(
            resolve_safe_download_destination(&dir, Path::new("../outside.json")),
            None
        );
        assert_eq!(
            resolve_safe_download_destination(&dir, Path::new("sub\\..\\outside.csv")),
            None
        );
        assert_eq!(
            resolve_safe_download_destination(Path::new("relative/dir"), Path::new("a.json")),
            None
        );

        #[cfg(unix)]
        {
            let link_path = canonical.join("dangling.json");
            std::os::unix::fs::symlink(canonical.join("nonexistent-target.json"), &link_path)
                .expect("create dangling symlink");
            let avoided = resolve_safe_download_destination(&dir, Path::new("dangling.json"))
                .expect("avoid dangling symlink");
            assert_eq!(avoided, canonical.join("dangling-1.json"));
        }

        let _ = fs::remove_dir_all(&dir);
    }
}
