# ADR-188: A cabinet of MCP servers, filled from mcps.flisk.si

**Status:** Accepted by the owner
**Date:** 2026-12-28
**Amends:** ADR-128 (connectors), ADR-125 point 5 (Claude's MCP check). Stages 2 and 3 also amend ADR-108 (no connector tokens in the app) and ADR-148 (Autopilot allows every call)

## Context

The owner wants the servers picked on [mcps.flisk.si](https://mcps.flisk.si/#board) to appear in Flisk Code too, so that Flisk Code has one cabinet for all of a person's MCP servers.

Read and tried on 2026-12-28:

- The site already has a [cabinet](https://mcps.flisk.si/cabinet/). "Keep" saves a server's id in that browser's storage and nowhere else. There is no sign-in and no server that knows the choice, so no other program can see it.
- Its list is public: [servers.json](https://mcps.flisk.si/servers.json), 47 servers. 17 need no account, 19 need a sign-in, 2 need a key, 9 run a program on the computer. 8 are from the community.
- 15 of the 17 without an account answered here. Together they have 34 tools, and their descriptions are about 29 KB, sent to the model with every request. 25 of the 34 say that they only read. The other two, and all servers with a sign-in except Flisk Connectors, could not be reached from the test machine.
- Flisk Code passes at most one server, named at launch with `--mcp`, to Claude only, in Co-pilot only, with a card for every call (ADR-128). Its own loop, which runs every other model, has no MCP client.
- The Mac app opens `flisk-code://new?q=` links only. Any page can open such a link, so it must never act by itself.

## Decision

It can be done. The website is where a person chooses; Flisk Code is where a server is turned on.

1. **One list.** Flisk Code reads `servers.json` and has no list of its own. A server's name, address and kind come from there, never from a link.
2. **From the website.** "Flisk Code" becomes one of the apps on the board and in the cabinet. Its button opens `flisk-code://cabinet?add=<id>,<id>`. The link carries ids only; an unknown id is dropped.
3. **A Cabinet page in Settings.** It shows the kept servers with a switch, what each needs, its tools and when it was last used. "Add more" searches the same list. Servers from a link appear there, off, marked "New".
4. **Turning on is a card on the approval origin** (ADR-105), as for Claude's sign-in (ADR-125). The card names the address, who made it and the tools. The main page and a link can only ask. Taking a server out or turning it off needs no card.
5. **What was approved is what runs.** The address and a hash of the tool list are saved with the approval in `~/.flisk-code/cabinet.json` (0600). When either changes, the server is off until the person looks again.
6. **Every model gets the same servers.** `packages/core` gets a small MCP client for https servers. Claude (this computer) gets the same set through `--mcp-config`; the strict flag stays, and the check at its start allows exactly those names. The addresses it gets are on 127.0.0.1: Flisk Code passes each call on itself, once, and only after its approval. So the limits of point 8 hold for Claude too, and no address or token of a server is in its files.
7. **Calls.** In Co-pilot every call has a card with its arguments. A server's own "read only" mark is shown but not trusted. Results are outside content (ADR-115). In Autopilot, servers without an account follow ADR-148. Servers with an account always ask, because a change at Stripe or GitHub cannot be undone here.
8. **Limits.** https only, no redirects, a time limit and a size limit for answers. At most 40 tools are on at once; the page shows the count and refuses the next server with the reason.

## Stages

ICE is impact × confidence × ease, each 1 to 10. Sizes are estimates.

| Stage | What | ICE | Size |
|---|---|---|---|
| 1 | Points 1 to 8 for the 17 servers without an account, and the website button | 8 × 9 × 6 = 432 | about 900 lines here, a small change in flisk-sh/awesome-mcp-servers |
| 2 | Servers with a sign-in or a key | 9 × 6 × 4 = 216 | about 600 lines |
| 3 | Picks appear by themselves, through the Flisk Account | 7 × 6 × 4 = 168 | a store and a sign-in on the website, about 200 lines here |
| 4 | Servers that run on the computer | 5 × 4 × 3 = 60 | not planned |

- **Stage 1** needs one click, "Open in Flisk Code", after picking. The Mac app needs a new version, because today's app ignores the link.
- **Stage 2** signs in as ADR-170 does: PKCE and a loopback listener, with the token in a 0600 file on the redaction list. Flisk Code names itself with a metadata document at an https address, the way the [MCP specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration) now prefers, and falls back to dynamic registration, which that version deprecates. Flisk Connectors comes first: it is one server for everything connected to a Flisk Account, and the only one whose sign-in was checked here.
  Built that way on 2026-12-28. The document is `website/public/site/oauth-client.json`. A registration is made anew for each sign-in, because the return address has a new port each time. A pasted key is offered for every server with an account, since some refuse apps they do not know. The token goes only to the address it was made for, and is ended at the server on sign-out where the server has a way.
- **Stage 3** is the full wish: pick on the website and it is in Flisk Code. A synced server still arrives off (point 4), so someone who gets into the website account cannot give the agent a tool.
- **Stage 4** starts other people's programs, often the newest npm version, with the person's own rights. It needs its own decision.

The browser version (ADR-187) gets the same page. Its button is a link to code.flisk.si with the same ids, and calls leave from the person's cloud machine.

## Alternatives considered

- **Only the gateway of ADR-128.** One server and three tools, but it covers what a Flisk Account connects, not the board. It becomes one entry in the cabinet.
- **The website talks to the app on 127.0.0.1.** Rejected: the guard (ADR-121) refuses other sites, and any page could try the same.
- **Put the address in the link.** Rejected: any page could then offer a server that is not on the list.
- **Read the person's Claude, Cursor or VS Code settings.** Rejected for the reasons in ADR-128: unreviewed tools and stored keys.
- **Copy a block, as for the other apps.** It works without a new link, but the person has to find a file and paste.

## Consequences

- ADR-128 rejected one config per provider, because a tool list can change without review. Points 1, 4 and 5 are the answer to that. The rest of the risk stays: a tool's description and answer are text from someone else, and can try to steer the model.
- Whoever can change the list can offer a server to everyone, but not turn it on.
- More tools cost context on every request and can make a model choose worse. That is why the count is limited and shown.
- `cabinet.json` can be written by an approved command, like `ai-login` (ADR-125 point 3).
- `--mcp` stays for a server that is not on the list.
- The servers tried answer to protocol versions of 2025. Version 2026-07-28 drops the opening handshake and sessions, so the client has to speak both.

## Owner's answers

1. 2026-12-28: build stages 1 and 2.
2. Point 7: servers with an account ask in Autopilot too, unless the owner says otherwise.
