#!/bin/sh
# Fails (exit 1) when CI's "lint" job would fail in the given directory (last argument):
# typecheck, invariants, budget caps, or committed bundles that differ from what the sources build to.
# Usage: sh scripts/factory-checks/lint.sh <dir>
for last; do :; done
dir=$last
[ -d "$dir" ] || { echo "no such directory: $dir" >&2; exit 2; }
cd "$dir" || exit 2
fail=0
run() { name=$1; shift; out=$("$@" 2>&1) || { echo "check \"lint\" failed: $name"; echo "$out" | tail -20; fail=1; }; }
base=origin/main
git rev-parse --verify -q "$base" >/dev/null || base=main
if git rev-parse --verify -q "$base" >/dev/null; then run budget node scripts/check-budget.mjs --base "$base"; fi
[ -d node_modules ] || bun install --frozen-lockfile --ignore-scripts >/dev/null 2>&1
run typecheck bun run typecheck
run invariants node scripts/check-invariants.mjs
# Bundles: rebuild, compare with what is on disk, then put the files back as they were.
tmp=$(mktemp -d)
cp -R app/web "$tmp/web"
bun scripts/build-astryx.mjs >/dev/null 2>&1
if ! diff -r "$tmp/web" app/web >/dev/null 2>&1; then
  echo "check \"lint\" failed: committed bundles differ from the sources (run bun scripts/build-astryx.mjs)"
  fail=1
fi
rm -rf app/web && cp -R "$tmp/web" app/web && rm -rf "$tmp"
exit $fail
