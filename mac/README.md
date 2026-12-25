# Flisk Code (macOS)

A native window around the local flisk-code server. The app starts `flisk-code --no-open <project>`, reads the
one-time launch link from its output and loads it in the window. The approvals page (ADR-105) shows as a card at the bottom
centre of the window while something is waiting. It is a separate native view with its own webview, so the chat page
cannot reach it.

**Install**: `curl -fsSL https://code.flisk.si/site/install.sh | sh`. The script holds the version and the checksum of the release it installs.

**Updates** (ADR-180): once a day, and on Settings > Check for updates, the installed app reads the version and checksum in that
script (it does not run it). It offers a newer release over the message box. After a click it downloads the zip, checks it, waits
until nothing is working, moves the old copy to the Trash and starts the new one. The "Update itself" switch turns the daily request off.

**A new release**: raise `version` in the root `package.json`. On main, CI builds the zip, starts it once and puts it into a draft
release `v<version>`. Check it, write the notes and publish it. Then put the two lines the build printed (version and sha256) into
`website/public/site/install.sh`.

**Or download the latest release yourself**: [Flisk-Code-macOS.zip](https://github.com/flisk-sh/code/releases/latest/download/Flisk-Code-macOS.zip). Unzip, drag to /Applications, then run `xattr -dr com.apple.quarantine "/Applications/Flisk Code.app"` once to clear the quarantine flag.

**Or build it yourself**:

    ./mac/build.sh && open "mac/build/Flisk Code.app"     # dev build: needs swiftc and Bun; runs this checkout

Drag the app to /Applications to keep it. `./mac/build.sh --release` builds a universal app (Apple Silicon and Intel)
with flisk-code compiled in (no Bun needed) and zips it to `mac/build/Flisk-Code-macOS.zip`.

Menu: Choose Project Folder (remembered; the sidebar row Open Workspace opens the same chooser through the chooseProject message), Provider settings (base URL, model, key file; the key file defaults to
`~/.flisk-code/key`, else `~/.flisk-code/openrouter-key`), Restart, Quit. Quitting stops the server.

Claude (this computer) is off by default. To turn it on (ADR-125), pick one of its models in the model picker and
confirm on the approvals card. Turn it off in Settings. `defaults write sh.flisk.code aiLogin claude` still works.

The terminal panel and one MCP server are off by default. Turn them on, then Restart:
`defaults write sh.flisk.code terminal -bool true` and `defaults write sh.flisk.code mcp linear-server`.
`defaults delete sh.flisk.code terminal` (or `mcp`) turns it off again.

Signing and notarization: set `FLISK_CODE_SIGN_IDENTITY` to a "Developer ID Application: ..." identity for
`build.sh --release`, then run `mac/notarize.sh` with `APPLE_API_KEY_PATH`, `APPLE_API_KEY_ID` and `APPLE_API_ISSUER_ID`.
Without an identity the app is ad-hoc signed and macOS blocks it after a browser download.

Links: `flisk-code://new?q=<text>` opens New Task with the text in the message box. It is never sent by itself, since any
page or app can open such a link. Flisk Browser uses it for "Fix in Flisk Code".

App switcher: a Code | Browser pill in the title bar (⌘1, ⌘2, View menu). Browser activates or opens Flisk Browser (`si.flisk.browser`); if it is not installed a sheet links to its releases. It sits left, after the back and forward buttons, and drops the shortcut hints, then the labels, when the sidebar is narrow. Code uses the app icon; Browser the Flisk Browser app icon (`mac/resources/browser.svg`, pre-rendered to PNG).
