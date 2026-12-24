#!/bin/sh
# Builds the .vsix next to the project folder. Needs Node.js; npx downloads vsce on first use.
set -eu
ROOT="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
node --test "$ROOT"/test/*.test.js
VERSION="$(node -p 'require(process.argv[1]).version' "$ROOT/extension/package.json")"
OUT="$ROOT/../project-git-dashboard-$VERSION.vsix"
rm -f "$OUT"
cd "$ROOT/extension"
npx --yes @vscode/vsce@3 package --allow-missing-repository --out "$OUT"
