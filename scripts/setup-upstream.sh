#!/usr/bin/env bash
# Fetches the original Tabby sources and applies the Tauri overlay on top of them.
# Result: ./upstream contains the upstream tree ready to be bundled by webpack.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
UPSTREAM_DIR="$ROOT/upstream"
TABBY_TAG="${TABBY_TAG:-v1.0.238}"

if [ ! -d "$UPSTREAM_DIR/.git" ]; then
    git clone --depth 1 --branch "$TABBY_TAG" https://github.com/Eugeny/tabby.git "$UPSTREAM_DIR"
fi

# Overlay: Tauri platform plugin + Tauri frontend entry + small core patch
rm -rf "$UPSTREAM_DIR/web-tauri" "$UPSTREAM_DIR/tabby-tauri"
cp -a "$ROOT/overlay/web-tauri" "$UPSTREAM_DIR/web-tauri"
cp -a "$ROOT/overlay/tabby-tauri" "$UPSTREAM_DIR/tabby-tauri"
cp "$ROOT/overlay/tabby-core/src/components/splitTabDropZone.component.ts" \
   "$UPSTREAM_DIR/tabby-core/src/components/splitTabDropZone.component.ts"

export ELECTRON_SKIP_BINARY_DOWNLOAD=1
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
YARN_FLAGS="--frozen-lockfile --ignore-scripts --ignore-engines --non-interactive --network-timeout 600000"

cd "$UPSTREAM_DIR"
yarn install $YARN_FLAGS
for pkg in web app tabby-electron tabby-core tabby-terminal tabby-settings tabby-local \
           tabby-linkifier tabby-community-color-schemes tabby-ssh tabby-plugin-manager \
           tabby-auto-sudo-password; do
    echo "==> yarn install ($pkg)"
    (cd "$pkg" && yarn install $YARN_FLAGS)
done

# ngx-translate-messageformat-compiler (used by tabby-core) needs @ngx-translate/core
# as a peer dependency; it is not part of tabby-core's yarn.lock, so fetch it explicitly.
NM="$UPSTREAM_DIR/tabby-core/node_modules/@ngx-translate"
mkdir -p "$NM/core"
curl -fsSL https://registry.npmjs.org/@ngx-translate/core/-/core-14.0.0.tgz \
    | tar -xz -C "$NM/core" --strip-components=1

# Cross-package symlinks (normally created by Tabby's dev bootstrap scripts)
mkdir -p node_modules
for d in tabby-*; do
    [ -d "$d" ] && ln -sfn "../$d" "node_modules/$d"
done
echo "upstream ready at $UPSTREAM_DIR"
