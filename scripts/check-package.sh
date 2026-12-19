#!/bin/sh
# Installs the packed package into an empty CommonJS project and an empty ESM
# project and loads it in both: the package ships one CommonJS build.
set -eu
tarball=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

mkdir "$work/cjs" "$work/esm"
(cd "$work/cjs" && npm init -y >/dev/null && npm install --silent --no-audit --no-fund "$tarball" \
  && node -e 'const m = require("@cloudrouters/ip-rotation-benchmark"); if (typeof m.runTest !== "function" || typeof m.summarize !== "function") process.exit(1); console.log("require ok", m.VERSION)')
(cd "$work/esm" && npm init -y >/dev/null && npm pkg set type=module && npm install --silent --no-audit --no-fund "$tarball" \
  && node --input-type=module -e 'import { runTest, summarize, VERSION } from "@cloudrouters/ip-rotation-benchmark"; if (typeof runTest !== "function" || typeof summarize !== "function") process.exit(1); console.log("import ok", VERSION)' \
  && ./node_modules/.bin/ip-rotation-benchmark --help >/dev/null && echo "bin ok")
