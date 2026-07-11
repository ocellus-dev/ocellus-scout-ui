# Ocellus Scout UI

**Optional sidebar UI for the [Ocellus Scout Cursor plugin](https://github.com/ocellus-dev/ocellus-scout-cursor).** Scout works fully on its own — this extension just surfaces what the plugin already produces (the security posture of your MCP servers and skills, your tool-call history, and what your agent session is costing) in the editor sidebar instead of raw JSON files.

> **Install the plugin first.** This extension is a pure *consumer*: it only reads and displays the plugin's output. Without [`ocellus-scout-cursor`](https://github.com/ocellus-dev/ocellus-scout-cursor) installed and active, the panels stay empty. You do **not** need this extension to use Scout.

## What it shows

The extension adds an **Ocellus** view container to the activity bar with four panels:

- **MCP Servers** — every local and remote MCP server detected in the workspace, with its registry reputation (risk level + assurance). Right-click a package server → **Check Server Reputation** to re-run the name+version lookup.
- **Skills** — every skill detected, with its assurance level and any dependency CVEs. Right-click a skill → **Ask Agent to Inspect Skill** to have the in-session agent read its code and record a deeper verdict.
- **Tool Usage** — a running log of MCP/tool calls (server, tool, success/failure, time).
- **Tokenomics** — token spend for the session, cost estimates, per-model / per-tool breakdown, and **per-commit token attribution** so you can see what each commit cost.

## Assurance levels

Every skill and server carries an **assurance** label describing *how much we actually know*, so a signal is never mistaken for something stronger:

| Level | Meaning |
|-------|---------|
| `reputation` | The registry recognizes this exact **name + version** and returns a community risk rating. A reputation signal — **not** a hash-integrity check. |
| `sca` | The skill's dependency manifest was scanned against [OSV](https://osv.dev) for known CVEs. Its *behavior* was not reviewed. |
| `inspected` | The in-session agent read the actual code and recorded a verdict (risk level + prompt-injection notes). The strongest signal in the free tier. |
| `unknown` | No rating available — the registry doesn't know this name+version (shown as **"not in registry"**), or the lookup failed. Never treated as "clean." |

`verified` (cryptographic hash integrity) is a separate, **enterprise-only** tier provided by the Shadow agent and is never synthesized here.

## How it works

The extension is a **pure consumer**. It never spawns a Python CLI and never talks to the network itself. It reads the files the plugin writes under `<workspace>/.cursor/ocellus/`:

| File | Panel |
|------|-------|
| `scan-results.json` (schema v2) | MCP Servers, Skills |
| `tool-events.jsonl` | Tool Usage |
| `token-events.jsonl` | Tokenomics |

The only subprocesses it launches are the plugin's own bundled **bash helpers** — `ocellus-scan.sh` (refresh discovery + reputation) and `ocellus-registry-check.sh` (look up one server). Deep code analysis is the in-session agent's job; the **Ask Agent to Inspect Skill** action hands that off to the agent rather than doing it in the extension.

## Requirements

- **[Ocellus Scout Cursor plugin](https://github.com/ocellus-dev/ocellus-scout-cursor)** — installed and active. It produces everything this UI displays.
- **macOS or Linux** — the plugin's helpers are bash scripts requiring `bash`, `jq`, and `curl` on `PATH`. (Windows is not currently supported by the plugin.)

## Install

Cursor installs extensions from the [Open VSX Registry](https://open-vsx.org). Search **"Ocellus Scout UI"** in the Extensions view, or install the `.vsix` directly:

```
Extensions view → ⋯ → Install from VSIX…
```

Open a workspace that has the plugin active, and the four panels populate on startup. Use the **⟳ Scan Workspace** button in a panel's title bar to refresh on demand.

## Commands

| Command | What it does |
|---------|--------------|
| **Ocellus: Scan Workspace** | Re-run Layer-A discovery + registry reputation (via the plugin's `ocellus-scan.sh`) and refresh the panels. |
| **Ocellus: Ask Agent to Inspect Skill** | Ask the in-session agent to read a skill's code and record an `inspected` verdict. |
| **Ocellus: Check Server Reputation** | Re-run the name+version registry lookup for one MCP server. |
| **Ocellus: Show Tool Usage Log** | Open the full tool-call log. |

## Troubleshooting

- **Panels are empty** — the plugin isn't active, or you haven't opened a workspace it has scanned. Make sure [`ocellus-scout-cursor`](https://github.com/ocellus-dev/ocellus-scout-cursor) is installed, **reload Cursor** (`Developer: Reload Window`), open a workspace, and hit **⟳ Scan Workspace**.
- **A server shows "not in registry"** — expected: the registry has no rating for that exact name+version. It's informational, not an error. For a deeper read of a skill, use **Ask Agent to Inspect Skill**.
- **A change isn't reflected** — the extension reads the data files on startup and on refresh. Click **⟳ Scan Workspace**, or reload the window.
- **Local MCP servers show "ask the agent to inspect"** — local servers aren't in the registry by design; ask the agent to inspect their code for a verdict.

## Privacy

The extension reads only local files inside your workspace and never makes network requests of its own. Any network activity (registry lookups, OSV scans) is performed by the plugin's helpers, not by this UI. See the [plugin's privacy notes](https://github.com/ocellus-dev/ocellus-scout-cursor#network-usage--privacy) for details.

## License

[MIT](LICENSE) — the same permissive license as the plugin. Ocellus Platform and the Shadow endpoint agent are separate, proprietary enterprise products.
