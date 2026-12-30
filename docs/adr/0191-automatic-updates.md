# ADR-191: Automatic updates, on or off in Settings

**Status:** Accepted by the owner
**Date:** 2026-12-30
**Supersedes in part:** ADR-180 (decisions 2 and 3: the click)

## Context

The installed Mac app found a new release and waited for a click. Releases now make themselves with every change ([flisk-sh/.github ADR 0023](https://github.com/flisk-sh/.github/blob/main/docs/adr/0023-a-mac-app-releases-itself.md)), so there would be a click to make almost every day. The owner asked for automatic updates that a setting turns on or off.

```
opens, then once a day       switch on, newer version        nothing works, person away
+----------------------+    +--------------------------+    +---------------------------+
| read version and sum | -> | download, compare sum,   | -> | swap, old copy to Trash,  |
| from code.flisk.si   |    | signature, id, version   |    | start again in background |
+----------------------+    +--------------------------+    +---------------------------+
   switch off: no request      any check fails: nothing        "Restart now": no wait
                               changes, next try in a day      for the person to leave
```

## Decision

1. The switch is called "Automatic updates" and is on unless the person turned it off. A saved "off" of the old "Update itself" switch stays off.
2. On: the app downloads and checks a newer release by itself, with the same checks as ADR-180.
3. It restarts only when no task or Factory run is working, no message waits to be sent, no command runs in the terminal panel, and the app is not in front or nobody touched the computer for five minutes. It comes back without taking the screen from another app.
4. While it waits, a line over the message box offers "Restart now".
5. Off: no request and no download. Turned off while an update waits, the downloaded copy is deleted. "Check for updates" still works, with a click to install.
6. After a failure nothing changes, and it tries by itself again after a day. The time is kept in `~/.flisk-code/update-failed`, so a restart does not start a loop.

## Alternatives considered

- **Sparkle.** Still a third-party framework (ADR-180).
- **Off by default.** People would stay on old builds, which is the problem.
- **Install when the app quits.** Many people never quit it, and the swap would race with the next start.

## Consequences

- ADR-180 kept the click because Apple has not notarized the app. New code now runs without one, so whoever controls code.flisk.si and the GitHub release reaches every Mac with the switch on. The checksum, the signature check and the attested build are the guard.
- Version 0.8.1 and older still need one click to get the first version that does this.
