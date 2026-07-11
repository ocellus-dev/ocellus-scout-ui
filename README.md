# Ocellus Scout UI

Sidebar panels for [Ocellus Scout](https://github.com/ocellus-dev/ocellus-scout-cursor) — see the security posture of the MCP servers and skills in your workspace, your tool-call history, and what your agent session is costing, all without leaving the editor.

> **This extension is the optional UI companion to the Ocellus Scout Cursor plugin.** The plugin does the work (detection, registry reputation, dependency CVE scans, agent inspection) and writes results to your workspace. This extension only *reads and displays* them. Install the plugin first — without it, the panels stay empty.

## What it shows

The extension adds an **Ocellus** view container to the activity bar with four panels:

- **MCP Servers** — every local and remote MCP server detected in the workspace, with its registry reputation (risk level + assurance). Right-click a server → **Check Server Reputation** to re-run the name+version lookup.
- **Skills** — every skill detected, with its assurance level (`reputation` / `sca` / `inspected` / `unknown`) and any dependency CVEs. Right-click a skill → **Ask Agent to Inspect Skill** to have the in-session agent read its code and record a deeper verdict.
- **Tool Usage** — a running log of MCP/tool calls (server, tool, success/failure, time).
- **Tokenomics** — token spend for the session, cost estimates, per-model / per-tool breakdown, and **per-commit token attribution** so you can see what each commit cost.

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

## Privacy

The extension reads only local files inside your workspace and never makes network requests of its own. Any network activity (registry lookups, OSV scans) is performed by the plugin's helpers, not by this UI. See the [plugin's privacy notes](https://github.com/ocellus-dev/ocellus-scout-cursor#network-usage--privacy) for details.

## License

[MIT](LICENSE) — the same permissive license as the plugin. Ocellus Platform and the Shadow endpoint agent are separate, proprietary enterprise products.
