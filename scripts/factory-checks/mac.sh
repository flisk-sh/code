#!/bin/sh
# Fails (exit 1) when CI's "mac" job would fail in the given directory (last argument):
# the native shell must compile, and the tests must pass.
# Tests run one file per process: a file that loads a DOM-less renderer must not leak into the next one.
# Usage: sh scripts/factory-checks/mac.sh <dir>
for last; do :; done
dir=$last
[ -d "$dir" ] || { echo "no such directory: $dir" >&2; exit 2; }
cd "$dir" || exit 2
fail=0
run() { name=$1; shift; out=$("$@" 2>&1) || { echo "check \"mac\" failed: $name"; echo "$out" | tail -20; fail=1; }; }
[ -d node_modules ] || bun install --frozen-lockfile --ignore-scripts >/dev/null 2>&1
if command -v xcrun >/dev/null 2>&1; then run swift-typecheck xcrun swiftc -typecheck mac/FliskCode.swift; fi
for f in $(git ls-files '*.test.ts' '*.test.tsx' '*.test.js' '*.test.mjs'); do
  [ -f "$f" ] && run "$f" bun test "./$f"
done
exit $fail
