# Tabby Tauri

An **Electron-free** build of [Tabby](https://github.com/Eugeny/tabby) (the terminal for a modern command line).

Instead of rewriting the UI, this project keeps the **original Tabby Angular frontend and plugins** untouched
and replaces only the Electron shell with:

| Layer | What it is | Role |
|---|---|---|
| `src-tauri/` | **Tauri 2** (Rust) host | Native window, menus/dialogs glue, ships and supervises the sidecar |
| `sidecar/` | Small **Node.js** process | PTY (`node-pty`), config/filesystem/process RPC, `russh` SSH relay (all platforms prebuilt) |
| `overlay/web-tauri/` | Webpack entry for the original frontend | Bundles the original `tabby-core`, `tabby-terminal`, `tabby-settings`, `tabby-local`, `tabby-ssh`, ... sources into one `bundle.js`; provides the Node/Electron API shims that talk to the sidecar over WebSocket/HTTP |
| `overlay/tabby-tauri/` | Tauri platform plugin (fork of `tabby-electron`) | Implements the `Platform`/`PTY` services the original plugins expect |
| `sidecar/vendor/russh/` | Upstream `russh` npm package | Native SSH transport; driven from the frontend through a handle-based RPC relay |

## Result

* **UI identical to Tabby** — same Angular components, themes, SCSS, icons, fonts, tab/split layout, settings UI.
* **No Electron** — window is a WebView (WebKitGTK / WKWebView / WebView2) hosted by Tauri.
* **Features** — local shells, profiles & settings, SSH (keys/agent/passphrase, known-hosts verification), SFTP file browser, port forwarding, plugin manager, auto-sudo-password, linkifier, community color schemes.

## Repository layout

```
overlay/           files applied on top of upstream Tabby (pinned commit 4f0654da)
scripts/           bootstrap / build helpers
sidecar/           Node sidecar (src, package.json, vendor/russh)
src-tauri/         Tauri (Rust) application
.github/workflows/ three-platform build + GitHub Release pipeline
```

## Building from source

Requirements: Node.js 22, Yarn 1, Rust (stable), plus Tauri's system prerequisites
(`libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev patchelf` on Linux).

```bash
# 1. fetch upstream Tabby (pinned commit) and apply the overlay
bash scripts/setup-upstream.sh

# 2. sidecar dependencies (node-pty ships prebuilds for linux/mac/win)
(cd sidecar && npm ci)

# 3. build the original frontend against the Tauri platform plugin
(cd upstream/web-tauri && node ../node_modules/webpack-cli/bin/cli.js --config webpack.config.mjs)

# 4. put a Node runtime where the packaged app expects it
mkdir -p src-tauri/bin && cp "$(command -v node)" src-tauri/bin/node

# 5. build installers
npm install -g @tauri-apps/cli@^2
tauri build --bundles deb      # Linux:   .deb
tauri build --bundles dmg      # macOS:   .dmg
tauri build --bundles nsis     # Windows: *-setup.exe
```

Development run (uses the local `sidecar/src/main.js` and system `node`):

```bash
cargo run --manifest-path src-tauri/Cargo.toml
# optional: TABBY_OPEN="user@host:22" opens an SSH tab on start
```

## Releases / CI

Pushing a `v*` tag triggers `.github/workflows/build.yml`, which builds on Linux, Windows and macOS
(arm64 + x64) and attaches the installers to the GitHub Release:

* `Tabby_<version>_amd64.deb` — Linux (Debian/Ubuntu)
* `Tabby_<version>_x64-setup.exe` — Windows (NSIS)
* `Tabby_<version>_aarch64.dmg` / `Tabby_<version>_x64.dmg` — macOS (Apple Silicon / Intel)

## License

Tabby and this derivative work are licensed under **MIT** (see upstream `LICENSE`).
