#!/bin/sh
# Fails (exit 1) when CI's "mac" job would fail in the given directory (last argument):
# the native shell must compile, and the whole suite must pass in one bun process, as CI runs it.
# Usage: sh scripts/factory-checks/mac.sh <dir>
for last; do :; done
dir=$last
[ -d "$dir" ] || { echo "no such directory: $dir" >&2; exit 2; }
cd "$dir" || exit 2
fail=0
run() { name=$1; shift; out=$("$@" 2>&1) || { echo "check \"mac\" failed: $name"; echo "$out" | tail -20; fail=1; }; }
[ -d node_modules ] || bun install --frozen-lockfile --ignore-scripts >/dev/null 2>&1
if command -v xcrun >/dev/null 2>&1; then run swift-typecheck xcrun swiftc -typecheck mac/FliskCode.swift; fi
run tests bun test
exit $fail
