#!/bin/sh
# Installs Flisk Code on a Mac: downloads one release, checks it, puts it in Applications and opens it.
#   curl -fsSL https://code.flisk.si/site/install.sh | sh
#
# What it changes on this Mac:
#   - adds "Flisk Code.app" to /Applications, or to ~/Applications when you cannot write to /Applications
#   - moves an older copy to the Trash (it deletes nothing of yours)
# It never asks for a password and changes no macOS setting.
#
# Apple has not notarized the app, so macOS blocks a copy that a browser downloaded. A file that curl saves has no quarantine
# mark, so macOS does not check this one app when it first opens. The checksum below takes that place: it is kept in this file,
# not next to the download, so a swapped download is refused.
# Source: https://github.com/flisk-sh/code (website/public/site/install.sh). The deploy of the website writes the newest release
# into these two lines, after it checked that our own build signed it.
version=0.6.1
sha256=f16a70fad9dbd801ce143451a61da01fc8d66e74309b6870ecf3688cb69e3f05

set -eu

fail() { echo "$1" >&2; exit 1; }

# In a function that is called on the last line, so a script that arrives cut off does nothing.
main() {
  [ "$(uname -s)" = "Darwin" ] || fail "This installs the Mac app. On Linux, run it from the source: https://github.com/flisk-sh/code"
  [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 13 ] || fail "Flisk Code needs macOS 13 or later."
  # Closing it would stop running tasks, so that is for the person to do.
  if pgrep -x FliskCode >/dev/null 2>&1; then fail "Flisk Code is open. Quit it, then run this again. Nothing was changed."; fi

  dir=/Applications
  [ -w "$dir" ] || { dir="$HOME/Applications"; mkdir -p "$dir"; }
  app="$dir/Flisk Code.app"
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT

  echo "Downloading Flisk Code $version..."
  curl --proto '=https' -fsSL "https://github.com/flisk-sh/code/releases/download/v$version/Flisk-Code-macOS.zip" -o "$tmp/app.zip" || fail "The download did not work. Nothing was changed."
  got="$(shasum -a 256 "$tmp/app.zip" | cut -d' ' -f1)"
  [ "$got" = "$sha256" ] || fail "The download is not the file we published, so it was not installed. Please tell us: https://github.com/flisk-sh/code/issues"
  ditto -x -k "$tmp/app.zip" "$tmp/new"
  [ -x "$tmp/new/Flisk Code.app/Contents/MacOS/FliskCode" ] || fail "The download did not contain Flisk Code.app. Nothing was changed."

  if [ -e "$app" ]; then
    mkdir -p "$HOME/.Trash"
    mv "$app" "$HOME/.Trash/Flisk Code $(date +%Y-%m-%d-%H%M%S).app"
    echo "Moved the older copy to the Trash."
  fi
  ditto "$tmp/new/Flisk Code.app" "$app"
  echo "Installed $app"
  [ -n "${FLISK_CODE_NO_OPEN:-}" ] || open "$app"
}

main
