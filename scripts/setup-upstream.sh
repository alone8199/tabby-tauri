#!/usr/bin/env bash
# Fetches the original Tabby sources and applies the Tauri overlay on top of them.
# Result: ./upstream contains the upstream tree ready to be bundled by webpack.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
UPSTREAM_DIR="$ROOT/upstream"
TABBY_REPO="${TABBY_REPO:-https://github.com/Eugeny/tabby.git}"
# Pinned upstream Tabby (master) commit that this overlay was developed against.
TABBY_COMMIT="${TABBY_COMMIT:-4f0654da4b95ed5b68a34abd09e15d268535c82d}"

if [ ! -d "$UPSTREAM_DIR/.git" ]; then
    git clone -q --depth 1 "$TABBY_REPO" "$UPSTREAM_DIR"
fi
if [ "$(git -C "$UPSTREAM_DIR" rev-parse HEAD 2>/dev/null || true)" != "$TABBY_COMMIT" ]; then
    if git -C "$UPSTREAM_DIR" fetch -q --depth 1 origin "$TABBY_COMMIT" 2>/dev/null; then
        git -C "$UPSTREAM_DIR" checkout -q FETCH_HEAD
    fi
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
