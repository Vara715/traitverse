# Traitverse Desktop Packaging (Tauri 2)

`apps/desktop/` wraps the **exact same** built web application (`apps/web/dist/`) and ES module Web Workers (`simulation.worker-*.js`, `experiment.worker-*.js`) inside a minimal Tauri 2 shell. No simulation, worker, renderer, or UI code is duplicated or forked.

> [!IMPORTANT]
> **Local / unsigned artifact preparation only.** Default builds keep all signing, notarization, and publishing credentials outside the repository and CI workflow. External publication, store submission, or signed release distribution requires explicit owner authorization (matching [docs/deployment/static-hosting.md](deployment/static-hosting.md#external-publication-authorization-checklist)).

## Shared web app & workspace layout

`apps/desktop/` is part of the `pnpm-workspace.yaml` workspace (`apps/*`) with a dependency-free `apps/desktop/package.json` (checked by `apps/desktop/scripts/verify-config.mjs` against `pnpm-lock.yaml`). Its Cargo / Tauri 2 shell under `apps/desktop/src-tauri/` is invoked with `@tauri-apps/cli` (`pnpm dlx @tauri-apps/cli@2`) or `cargo tauri`.

| Path | Purpose |
| --- | --- |
| `apps/desktop/src-tauri/tauri.conf.json` | Core Tauri 2 configuration: wraps `../../web/dist`, runs `pnpm build` from repo root (`cwd: "../../.."`), disables global Tauri and `assetProtocol`, sets strict CSP and `devCsp`, and configures `main` window with `create: false` and `useHttpsScheme: true`. |
| `apps/desktop/src-tauri/tauri.ci.conf.json` | Override (`beforeBuildCommand: ""`) used after an explicit verified `pnpm build` + bundle scan step in CI or offline scripts (avoids PowerShell inline JSON quoting issues). |
| `apps/desktop/src-tauri/tauri.linux.conf.json` | Linux bundle targets: `["deb", "appimage"]`. |
| `apps/desktop/src-tauri/tauri.windows.conf.json` | Windows bundle target: `["nsis"]` with `downloadBootstrapper` WebView2 mode and no embedded certificate thumbprint. |
| `apps/desktop/src-tauri/tauri.macos.conf.json` | macOS bundle targets: `["dmg", "app"]`, `minimumSystemVersion: "12.0"`, ad-hoc signing (`signingIdentity: "-"`), hardened runtime, and minimal entitlements. |
| `apps/desktop/src-tauri/entitlements.plist` | Minimal macOS hardened-runtime plist granting only `com.apple.security.cs.allow-jit` for WKWebView JavaScriptCore JIT. |
| `apps/desktop/src-tauri/capabilities/default.json` | Locked-down local capability: `local: true`, `windows: ["main"]`, `permissions: []`, and no `remote` origin block. |
| `apps/desktop/src-tauri/src/security.rs` | Pure-`std` security policy helpers (`is_allowed_navigation`, `is_allowed_download_url`, `sanitize_download_filename`, `resolve_safe_download_destination`) testable via `rustc --test` or `cargo test`. |
| `apps/desktop/src-tauri/src/lib.rs` & `main.rs` | Minimal Tauri 2 shell registering zero plugins and zero custom IPC commands; wires `on_navigation`, `on_new_window`, and `on_download` onto the `main` window. |
| `apps/desktop/src-tauri/icons/` | Valid PNG (`32x32`, `128x128`, `128x128@2x`), ICO (`16`/`32`/`48`/`256`, 32px first), and ICNS (`16`/`32`/`128`/`256`/`512`) desktop icons. |
| `apps/desktop/scripts/verify-config.mjs` | Dependency-free Node test suite checking workspace lockfile safety, CSP, capabilities, icons, absence of dotfiles/symlinks/keys, and CI workflow constraints. |
| `apps/desktop/scripts/collect-artifacts.mjs` | Cross-platform Node script copying `.deb`, `.AppImage`, `.exe`, and `.dmg` bundles into `apps/desktop/artifacts/` and writing `SHA256SUMS.txt`. |
| `.github/workflows/desktop.yml` | Read-only (`contents: read`) matrix CI workflow for Linux, Windows, macOS ARM64, and macOS Intel x64 uploading unsigned workflow artifacts. |

Note: build outputs under `apps/desktop/src-tauri/target/`, generated schemas under `apps/desktop/src-tauri/gen/`, and staged bundles under `apps/desktop/artifacts/` are local build outputs and should not be committed.

## Security posture

### 1. Minimal permissions & zero exposed IPC surface

- **Zero Tauri plugins** (`shell`, `fs`, `http`, `dialog`, `opener`, `updater` are all absent from `Cargo.toml`).
- **Zero custom `invoke_handler` commands** registered in `lib.rs`.
- **`app.withGlobalTauri: false`** prevents `window.__TAURI__` from being injected globally.
- **`capabilities/default.json`** sets `local: true`, `windows: ["main"]`, `permissions: []`, and omits `remote` completely, so neither local nor remote content is granted IPC permissions.
- **`app.security.assetProtocol.enable: false`** (`scope: []`) prevents exposing arbitrary filesystem paths over `asset://`.
- **`freezePrototype: false`** is intentionally kept at Tauri's default for now because global `Object.freeze(Object.prototype)` can break third-party rendering/charting libraries (Phaser 3.90.0 / Recharts 3.3.0) at runtime. Re-evaluate after live WebView testing across all platforms; with zero IPC commands and `permissions: []`, the IPC prototype-pollution attack surface is absent.

If future phases add native file pickers or window controls, grant only narrow `allow-*` permissions to `main` (never wildcard scopes or broad `default` plugin grants).

### 2. Local asset loading & worker behavior

- Production builds load `apps/web/dist/index.html` over Tauri's bundled custom protocol:
  - Linux / macOS: `tauri://localhost/`
  - Windows (`useHttpsScheme: true`): `https://tauri.localhost/` (secure context, avoids mixed-content quirks)
- `apps/web/vite.config.ts` defaults `base` to `'/'` and sets `worker.format: 'es'`, so both `assets/simulation.worker-*.js` and `assets/experiment.worker-*.js` load from the same `'self'` origin as ES module Web Workers.
- Do **not** build the desktop wrapper with an external CDN `VITE_BASE_PATH`; build `apps/web/dist/` at the default root `/` base path.
- **Service worker note (`apps/web/public/sw.js`):** `apps/web/src/main.tsx` calls `registerOfflineServiceWorker()` in production builds. On `tauri://localhost` (non-`http`/`https`), service-worker registration is unsupported or rejected and caught inside `apps/web/src/offline/register.ts` without crashing the app, leaving offline status as `error`/`unsupported` even though assets are already bundled locally. On Windows (`https://tauri.localhost`), WebView2 treats the origin as HTTPS; verify during live Windows testing that `sw.js` does not interfere with cached updates or `#scenario=v1.` share fragments (`sw.js` keeps a 2,048-char cap on asset fetches/pathnames while allowing canonical `#scenario=v1.` navigation fragments up to `64 KiB + 2 KiB`).

### 3. Restrictive CSP

Production `app.security.csp` in `tauri.conf.json`:

| Directive | Value | Rationale |
| --- | --- | --- |
| `default-src` | `'self'` | Blocks all external origins by default. |
| `script-src` | `'self'` | Strict local scripts only: no `'unsafe-inline'`, no `'unsafe-eval'`, no `blob:`, no `data:`, no remote hosts. |
| `style-src` | `'self' 'unsafe-inline'` | Required because React components in `apps/web/src` emit inline `style={{ ... }}` attributes (colors, widths, editor coordinates). |
| `img-src` | `'self' data:` | Local assets plus `data:` URIs used internally by Phaser 3 default textures; no remote images. |
| `font-src` | `'self'` | System/local fonts only; no remote font CDNs. |
| `worker-src` | `'self'` | Permits same-origin ES module workers (`simulation.worker-*.js`, `experiment.worker-*.js`). |
| `child-src` | `'self'` | Fallback directive for older WebKit engines. |
| `connect-src` | `'self' ipc: http://ipc.localhost` | Same-origin local requests plus Tauri 2's internal IPC bridge; zero remote network origins. |
| `media-src` | `blob:` | Permits local captured video `<video>` preview playback (`webm`/`mp4`). |
| `object-src` | `'none'` | Blocks embedded plugins/objects. |
| `frame-src` | `'none'` | Blocks nested iframes. |
| `frame-ancestors` | `'none'` | Blocks framing. |
| `base-uri` | `'none'` | Prevents `<base>` injection. |
| `form-action` | `'none'` | Blocks form exfiltration. |
| `manifest-src` | `'self'` | Local manifests only. |

`dangerousDisableAssetCspModification` is scoped narrowly to `["style-src"]` (never `true` and never `script-src`). Without this, Tauri injects compile-time hashes/nonces into `style-src`, causing browsers to ignore `'unsafe-inline'` and break React inline style attributes. `devCsp` allows `http://localhost:5173`, `http://127.0.0.1:5173`, and `ws://` **only** during `tauri dev`.

### 4. Remote content isolation & safe file operations

`apps/desktop/src-tauri/Cargo.toml` enables Tauri's `unstable` feature solely to attach `WebviewWindowBuilder::on_new_window` and `on_download` alongside `on_navigation`:

- **Navigation allowlist (`on_navigation`):** permits only exact local origins (`tauri://localhost` on Linux/macOS, `https://tauri.localhost` on Windows, plus `localhost:5173`/`127.0.0.1:5173` only when `tauri::is_dev()` is `true`). Rejects remote `http://`/`https://`, `file://`, `data:`, `javascript:`, `blob:`, userinfo (`@`), unexpected ports, subdomain spoofing, backslashes, control chars, and `..` / `%2e%2e` traversal. Allows long `#scenario=v1.` fragments up to `65,536` bytes.
- **New windows denied (`on_new_window`):** unconditionally returns `NewWindowResponse::Deny`, isolating `window.open()` and `target="_blank"` attempts.
- **Safe exports (`on_download`):**
  - Permits downloads **only** from `blob:` URLs whose inner origin matches the local app origin (matching Traitverse's JSON/CSV/replay exports in `ReplayView.tsx`, `EditorView.tsx`, and `experiments/download.ts`). Remote `http://`/`https://`, `file://`, `data:`, and foreign `blob:` URLs are denied.
  - Rejects `..` segments, hidden dotfiles (leading `.`), control characters, Windows forbidden characters (`< > : " / \ | ? *`), and Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, including prefixes like `CON.json`).
  - Restricts output extensions strictly to `.json`, `.csv`, `.webm`, and `.mp4`, enforces a 128-byte filename cap, canonicalizes the OS Downloads directory (`app.path().download_dir()`), confirms parent containment, and appends `-1`..`-999` using `symlink_metadata` so existing files and symlinks are never overwritten.
  - **Runtime caveat to verify:** some older WebKitGTK builds pass an empty or UUID-only filename instead of the `<a download="...">` attribute for `blob:` downloads; verify JSON/CSV/replay exports on real Linux, Windows, and macOS WebViews.

## Toolchains by platform

Shared prerequisites across all platforms (matching root `package.json`):

- **Node.js:** `^22.12.0 || ^24.0.0 || ^26.0.0` (CI uses `22.15.0` to match `.github/workflows/ci.yml`; local MVP baseline used `v26.14.0`).
- **pnpm:** `10.28.0` (via `packageManager` / Corepack).
- **Rust:** stable toolchain via `rustup` (`rustc` + `cargo`).
- **Tauri 2 CLI:** `@tauri-apps/cli@2` (invoked via `pnpm dlx @tauri-apps/cli@2`) or `cargo install tauri-cli --version "^2" --locked`.

| Platform | Target triple | Required OS dependencies / toolchain | Output bundles |
| --- | --- | --- | --- |
| **Linux (Ubuntu 24.04)** | `x86_64-unknown-linux-gnu` | `build-essential`, `file`, `libayatana-appindicator3-dev`, `libfuse2t64`, `libgtk-3-dev`, `librsvg2-dev`, `libssl-dev`, `libwebkit2gtk-4.1-dev`, `patchelf`, `xdg-utils` (note: Tauri 2 requires `webkit2gtk-4.1`, not `4.0`) | `.deb`, `.AppImage` |
| **Linux (Arch Linux)** | `x86_64-unknown-linux-gnu` | `webkit2gtk-4.1`, `gtk3`, `libayatana-appindicator`, `librsvg`, `openssl`, `patchelf`, `base-devel`, `file`, `xdg-utils` | `.deb` / `.AppImage` (note: Debian tooling may be absent; AppImage requires `APPIMAGE_EXTRACT_AND_RUN=1` without FUSE) |
| **Windows 10/11 (x64)** | `x86_64-pc-windows-msvc` | Visual Studio Build Tools (`Desktop development with C++`, MSVC + Windows SDK), Microsoft Edge WebView2 Runtime (preinstalled on Windows 11; NSIS downloads bootstrapper otherwise). Tauri CLI downloads NSIS tooling automatically when bundling. | NSIS `-setup.exe` |
| **macOS 12+ (Apple Silicon)** | `aarch64-apple-darwin` | Xcode Command Line Tools (`xcode-select --install`) and Rust target `aarch64-apple-darwin` | `.dmg`, `.app` |
| **macOS 12+ (Intel x64)** | `x86_64-apple-darwin` | Xcode Command Line Tools (`xcode-select --install`) and Rust target `x86_64-apple-darwin` | `.dmg`, `.app` |

## Local artifact generation

Run from the repository root after installing workspace dependencies (`pnpm install --frozen-lockfile`):

### 1. Pre-flight verification (all platforms)

```sh
node --test apps/desktop/scripts/verify-config.mjs
pnpm build
node --experimental-strip-types --input-type=module -e "import { checkBundle } from './tests/acceptance/bundle.ts'; console.info('Production assets checked', checkBundle('apps/web/dist'))"
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib
```

*(On Node 24+ or 26+, `--experimental-strip-types` is optional. To test only the pure-`std` Rust security policy without downloading Cargo crates, run `rustc --edition 2021 --test apps/desktop/src-tauri/src/security.rs -o /tmp/security_tests && /tmp/security_tests`.)*

### 2. Build unsigned platform bundles

Linux x64:

```sh
cd apps/desktop
APPIMAGE_EXTRACT_AND_RUN=1 pnpm dlx @tauri-apps/cli@2 build --target x86_64-unknown-linux-gnu --bundles deb,appimage --config src-tauri/tauri.ci.conf.json
cd ../..
node apps/desktop/scripts/collect-artifacts.mjs --bundle-dir apps/desktop/src-tauri/target/x86_64-unknown-linux-gnu/release/bundle --out-dir apps/desktop/artifacts
```

Windows x64 (PowerShell or Git Bash):

```powershell
Set-Location apps/desktop
pnpm dlx @tauri-apps/cli@2 build --target x86_64-pc-windows-msvc --bundles nsis --config src-tauri/tauri.ci.conf.json
Set-Location ../..
node apps/desktop/scripts/collect-artifacts.mjs --bundle-dir apps/desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle --out-dir apps/desktop/artifacts
```

macOS ARM64 (Apple Silicon) or Intel x64:

```sh
# Use aarch64-apple-darwin (Apple Silicon) or x86_64-apple-darwin (Intel)
cd apps/desktop
pnpm dlx @tauri-apps/cli@2 build --target aarch64-apple-darwin --bundles dmg,app --config src-tauri/tauri.ci.conf.json
cd ../..
node apps/desktop/scripts/collect-artifacts.mjs --bundle-dir apps/desktop/src-tauri/target/aarch64-apple-darwin/release/bundle --out-dir apps/desktop/artifacts
```

Interactive development window (requires installed system WebView dependencies):

```sh
cd apps/desktop
pnpm dlx @tauri-apps/cli@2 dev
```

*(Tauri's `beforeBuildCommand` in `tauri.conf.json` automatically invokes `pnpm build` from the repository root if you omit `--config src-tauri/tauri.ci.conf.json`.)*

## CI workflow

[`.github/workflows/desktop.yml`](../.github/workflows/desktop.yml) defines four matrix jobs on supported GitHub-hosted runners:

- `ubuntu-24.04` → `x86_64-unknown-linux-gnu` (`.deb`, `.AppImage`)
- `windows-latest` → `x86_64-pc-windows-msvc` (NSIS `.exe`)
- `macos-15` → `aarch64-apple-darwin` (`.dmg`, `.app`)
- `macos-15-intel` → `x86_64-apple-darwin` (`.dmg`, `.app`)

Properties:

- Read-only `permissions: { contents: read }` — does **not** create releases, push tags, or publish externally.
- Triggers on `workflow_dispatch` and on `push`/`pull_request` touching desktop, web, packages, content, root manifests, or the workflow file.
- Uploads installers plus `SHA256SUMS.txt` as GitHub workflow artifacts (14-day retention) with `if-no-files-found: error`.
- References **zero** signing, notarization, or updater secrets in the default build.

## Signing, notarization, and publishing limitations

Default local and CI builds are **unsigned** (ad-hoc signed on macOS via `"signingIdentity": "-"`). Keep all certificates, private keys, API keys, and passwords **outside** the repository and default build:

- **Linux (`.deb`, `.AppImage`):** unsigned packages can be installed/run locally (`chmod +x *.AppImage` or `sudo apt install ./Traitverse_*.deb`). APT repository GPG signing or AppImage signature verification is not configured.
- **Windows (NSIS `.exe`):** unsigned installers trigger **Microsoft Defender SmartScreen** warnings (`Windows protected your PC`). Production distribution requires an Authenticode certificate (EV/OV or Azure Trusted Signing) injected strictly via a separate, manually authorized release workflow or local signing environment (`certificateThumbprint` or custom `signCommand`), never committed in `tauri.windows.conf.json`.
- **macOS (`.dmg`, `.app`):** builds use ad-hoc signing (`signingIdentity: "-"`) with `hardenedRuntime: true` and `entitlements.plist` to keep inner Mach-O signatures consistent without an Apple Developer account. Because builds are **not** Developer ID signed or notarized, **Gatekeeper** warns that Apple cannot verify the app on first launch (users testing local builds must use System Settings → Privacy & Security → Open Anyway). Production distribution requires Developer ID Application credentials and Apple notarization credentials supplied outside the default build.
- **Auto-updater:** intentionally omitted (`tauri-plugin-updater` is not installed and no updater keys exist).
- **Secrets hygiene:** never store `.pem`, `.key`, `.p12`, `.pfx`, `.cer`, or `.crt` files in `apps/desktop/`, and never inject credentials into `VITE_*` variables.

## Observed verification results vs. unverified builds

> [!NOTE]
> The table below reflects exact observations from the headless Arch Linux x86_64 worktree where this Tauri 2 wrapper was authored (`2026-12-26`). Environment constraints in that worktree: no `node_modules`, no network access, no package installation, and `webkit2gtk-4.1` not installed.

| Check / Target | Status | Observed evidence or missing prerequisite |
| --- | --- | --- |
| `apps/desktop/scripts/verify-config.mjs` (`node --test`) | **Verified (local)** | Passed `6/6` tests on Node `v26.14.0` in this worktree. Validates presence of `apps/desktop/package.json` in `pnpm-lock.yaml` with zero JS runtime dependencies, CSP directives (including `media-src: blob:`), capability lockdown, platform targets, icon headers, clean directory entries (no dotfiles/symlinks/keys), and read-only secret-free `desktop.yml`. |
| `apps/desktop/scripts/collect-artifacts.mjs` | **Verified (local)** | Syntax-checked (`node --check`) and smoke-tested on synthetic `.deb`/`.AppImage`/`.exe`/`.dmg` fixtures on Node `v26.14.0` (verified staging + `SHA256SUMS.txt` output; fixtures deleted afterward). |
| `apps/desktop/src-tauri/src/security.rs` (`rustc --test`) | **Verified (local)** | Compiled with `rustc 1.97.1 --edition 2021 -D warnings --test` (pure `std`) and passed `7/7` tests covering Linux, macOS, and Windows policy paths via `AppPlatform`. Tests navigation allowlist, spoofing/traversal rejection, long `#scenario=v1.` fragments, same-origin `blob:` download guard, filename/reserved-name/extension sanitization, non-overwriting destination resolution, and dangling symlink avoidance. |
| Icon assets (`apps/desktop/src-tauri/icons/*`) & `entitlements.plist` | **Verified (local)** | Verified PNG (`32x32`, `128x128`, `128x128@2x`), ICO (4 PNG-in-ICO entries: 32/16/48/256), and ICNS (`icp4`/`icp5`/`ic07`/`ic08`/`ic09`) chunk headers/sizes, and parsed `entitlements.plist` with Python `plistlib`. |
| `.github/workflows/desktop.yml` YAML AST parse | **Unverified (AST)** | `PyYAML` is not installed in this worktree; workflow invariants were checked by `verify-config.mjs` regex/substring assertions, and full YAML/runner validation awaits GitHub Actions. |
| Web build baseline (`apps/web/dist/`) | **Prior baseline only** | 2026-12-26 MVP baseline passed `pnpm lint`, `pnpm typecheck`, `pnpm build` (6 assets), `checkBundle`, Vitest (40 files / 269 tests), and Quick Start parity on Linux x64 (Node `v26.14.0`, pnpm `10.28.0`, Chromium `141.0.7390.37`). Pending verifier rerun after static-hosting base-path changes; not rebuilt inside this worktree because `node_modules` is absent. |
| `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --lib` (with `tauri` crate) | **Unverified** | Requires crates.io download (`tauri` / `tauri-build` v2), `apps/web/dist/`, and `webkit2gtk-4.1` dev libraries. |
| Linux x64 bundle (`.deb`, `.AppImage`) & WebKitGTK runtime | **Unverified** | `webkit2gtk-4.1` is absent in this host (`pkg-config` returned not found) and network/install are disabled. Must verify on `ubuntu-24.04` CI or local Linux host: launch, Phaser 3 WebGL/Canvas rendering, both ES module workers, CSP console clean check, IndexedDB persistence, `sw.js` non-crash behavior, remote link blocking, `window.open` blocking, and `.json`/`.csv`/replay `blob:` downloads. |
| Windows x64 bundle (NSIS `.exe`) & WebView2 runtime | **Unverified** | No Windows host or cross-toolchain available locally. Must verify on `windows-latest` runner and a Windows 10/11 machine: `https://tauri.localhost` origin, CSP, `sw.js` behavior (including long `#scenario=v1.` URLs), workers, and `.json`/`.csv` downloads. |
| macOS ARM64 (`macos-15`) & Intel x64 (`macos-15-intel`) bundles (`.dmg`, `.app`) & WKWebView runtime | **Unverified** | No macOS host available locally. Must verify ad-hoc signing with `entitlements.plist`, hardened runtime compatibility with WKWebView/Phaser/Recharts, workers, CSP, and downloads on real macOS runners/hardware. |
| Signed/notarized builds & external release | **Not configured / unverified** | Intentionally excluded from default builds; requires separate owner authorization and external credentials. |
| Existing MVP app defects inside shared web app | **Updated in V3** | IndexedDB v1→v2 upgrade ordering, `sw.js` long `#scenario=v1.` offline reloads, team scoring, and elimination are fixed in source (pending loopback-enabled browser rerun per [docs/V3_BASELINE.md](V3_BASELINE.md)). Software WebGL (SwiftShader) remains below `60` FPS; hardware GPU benchmarking remains open. |
