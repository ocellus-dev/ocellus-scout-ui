# Changelog

All notable changes to the Ocellus Scout UI extension are documented here.
Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); this
project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.2] — 2026-07-11

- **Icon: transparent corners** — the badge's rounded-tile corners are now
  true alpha instead of flattened white, so the icon blends into the
  marketplace banner and dark editor themes alike.

## [0.5.1] — 2026-07-11

- **New marketplace icon** — the Ocellus brand badge (orange ring + wordmark on
  dark), rendered from the same SVG used across ocellus.dev.

## [0.5.0] — 2026-07-11

First public release — the optional sidebar UI companion to the Ocellus Scout
Cursor plugin.

- **MCP Servers panel** — detected local/remote servers with registry
  reputation; per-server "Check Server Reputation" action.
- **Skills panel** — detected skills with assurance level and dependency CVEs;
  per-skill "Ask Agent to Inspect Skill" action that hands deep analysis to the
  in-session agent.
- **Tool Usage panel** — running log of MCP/tool calls.
- **Tokenomics panel** — session token spend, cost estimates, per-model /
  per-tool breakdown, and per-commit token attribution.
- **Pure consumer** — reads `scan-results.json` (v2), `tool-events.jsonl`, and
  `token-events.jsonl` from `<workspace>/.cursor/ocellus/`; spawns only the
  plugin's bundled bash helpers, never a Python CLI, and makes no network
  requests of its own.
