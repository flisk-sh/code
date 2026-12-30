#!/usr/bin/env bash
# Builds "build/Flisk Code.app" next to this script.
#   ./build.sh            dev build: runs `bun bin/flisk-code.ts` from this checkout
#   ./build.sh --release  universal app (Apple Silicon + Intel) with flisk-code compiled in, no Bun needed,
#                         zipped to build/Flisk-Code-macOS.zip
set -euo pipefail
release=false; [[ "${1:-}" = "--release" ]] && release=true
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/.." && pwd)"
out="$here/build"; app="$out/Flisk Code.app"
# Version: FLISK_CODE_VERSION wins for a release, else the root package.json version.
# The launcher's `version` command reads the same field, so the app and the CLI always agree.
version="${FLISK_CODE_VERSION:-$(cd "$repo" && bun -p 'require("./package.json").version')}"
version="${version#v}"
rm -rf "$app"; mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$out/tmp"

# icon, delivered from flisk-sh/flisk-emoji (its docs/adr/0003), never built here
cp "$here/icon/AppIcon.icns" "$app/Contents/Resources/AppIcon.icns"

# binary (bake the repo dir)
sed "s|__BAKED_REPO_DIR__|$repo|" "$here/FliskCode.swift" > "$out/tmp/main.swift"
if $release; then
  for arch in arm64 x86_64; do
    swiftc -O -target "$arch-apple-macos13.0" "$out/tmp/main.swift" -o "$out/tmp/FliskCode-$arch" -framework AppKit -framework WebKit
  done
  lipo -create "$out/tmp/FliskCode-arm64" "$out/tmp/FliskCode-x86_64" -output "$app/Contents/MacOS/FliskCode"
  # flisk-code as one executable per architecture (the UI files are embedded by app/server/web-files.ts), joined.
  (cd "$repo" && bun install --frozen-lockfile --ignore-scripts >/dev/null 2>&1 || bun install --ignore-scripts >/dev/null)
  for t in arm64 x64; do
    (cd "$repo" && bun build --compile --minify --target="bun-darwin-$t" bin/flisk-code.ts --outfile "$out/tmp/flisk-code-$t" >/dev/null)
  done
  lipo -create "$out/tmp/flisk-code-arm64" "$out/tmp/flisk-code-x64" -output "$app/Contents/Resources/flisk-code" 2>/dev/null \
    || cp "$out/tmp/flisk-code-$(uname -m | sed s/x86_64/x64/)" "$app/Contents/Resources/flisk-code"
else
  swiftc -O "$out/tmp/main.swift" -o "$app/Contents/MacOS/FliskCode" -framework AppKit -framework WebKit
fi

cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Flisk Code</string>
  <key>CFBundleDisplayName</key><string>Flisk Code</string>
  <key>CFBundleIdentifier</key><string>sh.flisk.code</string>
  <key>CFBundleExecutable</key><string>FliskCode</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$version</string>
  <key>CFBundleVersion</key><string>$version</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSMicrophoneUsageDescription</key><string>Flisk Code listens when you press the microphone, and writes your words in the message box.</string>
  <key>CFBundleURLTypes</key><array><dict><key>CFBundleURLName</key><string>sh.flisk.code</string><key>CFBundleURLSchemes</key><array><string>flisk-code</string></array></dict></array>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
# Signing: FLISK_CODE_SIGN_IDENTITY is a "Developer ID Application: ..." identity; without it the app is ad-hoc
# signed, which macOS blocks after a browser download. Developer ID signing uses the hardened runtime and a timestamp.
identity="${FLISK_CODE_SIGN_IDENTITY:--}"
if [[ "$identity" = "-" ]]; then
  # --deep does not reach a program in Resources, and Bun leaves an invalid signature on the Intel half of it.
  [[ -f "$app/Contents/Resources/flisk-code" ]] && codesign --force -s - "$app/Contents/Resources/flisk-code"
  codesign --force --deep -s - "$app"
else
  ents="$here/entitlements.plist"
  [[ -f "$app/Contents/Resources/flisk-code" ]] && codesign --force --options runtime --timestamp --entitlements "$ents" -s "$identity" "$app/Contents/Resources/flisk-code"
  codesign --force --options runtime --timestamp --entitlements "$ents" -s "$identity" "$app"
  codesign --verify --deep --strict --verbose=2 "$app"
fi
if $release; then
  rm -f "$out/Flisk-Code-macOS.zip"
  (cd "$out" && ditto -c -k --keepParent "Flisk Code.app" "Flisk-Code-macOS.zip")
  echo "Zipped: $out/Flisk-Code-macOS.zip"
  echo "For website/public/site/install.sh, once this zip is the published release:"
  echo "version=$version"
  echo "sha256=$(shasum -a 256 "$out/Flisk-Code-macOS.zip" | cut -d' ' -f1)"
fi
echo "Built: $app"
