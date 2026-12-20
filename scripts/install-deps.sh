#!/bin/bash
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
UP="$ROOT/upstream"
LOGS="$ROOT/logs"
export PATH="/opt/nodejs/22/bin:$PATH"
export ELECTRON_SKIP_BINARY_DOWNLOAD=1
cd "$UP"
if [ "${1:-all}" = "all" ] || [ "${1:-}" = "root" ]; then
  echo "=== root $(date +%T)"; yarn install --ignore-scripts --network-timeout 1000000 > "$LOGS/inst-root.log" 2>&1; echo "root exit=$?"
fi
echo "=== app $(date +%T)"; (cd "$UP/app" && yarn install --force --ignore-scripts --network-timeout 1000000 > "$LOGS/inst-app.log" 2>&1); echo "app exit=$?"
echo "=== web $(date +%T)"; (cd "$UP/web" && yarn install --force --ignore-scripts --network-timeout 1000000 > "$LOGS/inst-web.log" 2>&1); echo "web exit=$?"
for p in ${PLUGINS:-tabby-core tabby-terminal tabby-local tabby-ssh tabby-settings tabby-community-color-schemes tabby-linkifier tabby-plugin-manager tabby-electron tabby-serial tabby-telnet tabby-auto-sudo-password tabby-web}; do
  echo "=== $p $(date +%T)"
  (cd "$UP/$p" && yarn install --force --ignore-scripts --network-timeout 1000000 > "$LOGS/inst-$p.log" 2>&1); echo "$p exit=$?"
done
mkdir -p "$UP/node_modules"
for x in tabby-core tabby-settings tabby-terminal tabby-web tabby-community-color-schemes tabby-ssh tabby-serial tabby-telnet tabby-local tabby-electron tabby-plugin-manager tabby-linkifier tabby-auto-sudo-password; do ln -sfn ../$x "$UP/node_modules/$x"; done
echo "=== ALL DONE $(date +%T)"
