# ADR-175: Commands get a time limit you can see, more of the environment, and file tools that handle large and Windows files

**Status:** Accepted by the owner
**Date:** 2026-12-25
**Amends:** ADR-114 (run_command), ADR-139 (environment)

## Context

Every command is killed at 120 seconds, and the message blames a password prompt (#387). Long output keeps its start and loses the failure at the end (#388). Commands get no proxy, certificate or `JAVA_HOME` variables, so builds fail behind a company proxy (#389). `read_file` stops at 256 KB, `search` ignores `.gitignore` and patterns, and edits to files with Windows line ends fail or mix them (#382 to #385). `git_write` is offered to the model but nothing runs it (#386). `web_fetch` returns raw HTML (#395).

## Decision

1. `run_command` takes an optional `timeout_seconds`: default 120, at most 1,800. The card shows it. The message names the limit and says that the command was still running.
2. Output over the cap keeps the first quarter and the last three quarters, with the number of bytes left out between them.
3. The environment also passes `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` (and lower case), `SSL_CERT_FILE`, `SSL_CERT_DIR`, `NODE_EXTRA_CA_CERTS`, `REQUESTS_CA_BUNDLE`, `JAVA_HOME`, `ANDROID_HOME`, `GOPATH` and `CI`. A user name or password inside a proxy address is removed. More names can be added in Settings. A name that looks like a token, key, secret or password is refused there.
4. `read_file` takes a start line and a number of lines. `search` takes a folder and an optional regular expression, uses the files Git lists in a repository, and says when it stopped early.
5. `edit_file` matches whatever the line ends are and writes back the ones the file had. `write_file` keeps them for a file that exists.
6. `git_write` is removed from what the model is offered. Commits go through `run_command`, which has a card.
7. `web_fetch` returns the readable text of an HTML page. A `raw` flag returns the source.

## Alternatives considered

- **Pass the whole environment.** It would hand every token in the person's shell to every command (ADR-139).
- **Build `git_write`.** It duplicates `git` through `run_command` and needs its own set of refusals.

## Consequences

- A command can hold a task for 30 minutes when the model asks for it. Stop still ends it at once.
- A regular expression runs in a worker with a time limit, so a bad pattern cannot freeze the app.
