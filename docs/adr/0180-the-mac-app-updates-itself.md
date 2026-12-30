# ADR-180: The installed Mac app offers an update and installs it after a click

**Status:** Accepted by the owner
**Date:** 2026-12-25
**Extends:** ADR-110 (distribution)
**Since 2026-12-30:** releases and the two lines of the installer are made by CI, with no click by us ([flisk-sh/.github ADR 0023](https://github.com/flisk-sh/.github/blob/main/docs/adr/0023-a-mac-app-releases-itself.md)).
**Superseded in part by:** [ADR-191](0191-automatic-updates.md): with the switch on, decisions 2 and 3 need no click.

## Context

"Update itself" only works in a source checkout, because it pulls and rebuilds. The app that people download has no checkout, so the switch is off there and every fix needs a manual install. The one-line installer already downloads one release, checks it against a checksum kept in the script on code.flisk.si, and moves the old copy to the Trash.

## Decision

1. Once a day, and on "Check for updates", the app reads the version and checksum from `https://code.flisk.si/site/install.sh`. It does not run that script.
2. When the version is newer, the app shows "Update to X" with a link to the notes. Nothing is downloaded before the click.
3. After the click it downloads the zip from the GitHub release, compares the checksum, checks the code signature, and waits until no task or Factory run is working. It then swaps the app, moves the old copy to the Trash and starts again.
4. When any check fails, nothing changes and the app says why.
5. The "Update itself" switch controls the daily check. Off means that no request is made.

## Alternatives considered

- **Sparkle.** The usual choice, but it is a third-party framework, and the budget allows no native dependency.
- **Update without a click.** The app is not notarized, so the person should choose when new code runs.

## Consequences

- Whoever controls code.flisk.si and the GitHub release can ship an update. That is the trust the installer has today.
- The first version with this still has to be installed by hand.
- The check is a request to code.flisk.si, which is added to the first-run disclosure.
