/**
 * Ocellus Scout UI — sidebar panels for the Ocellus Scout Cursor plugin.
 *
 * This extension is a PURE CONSUMER. It does NOT spawn a Python `ocellus` CLI.
 * It reads data produced by the Cursor-native plugin (scan-results.json v2,
 * tool-events.jsonl, token-events.jsonl) and renders it in tree views.
 *
 * The only processes it spawns are the plugin's own bundled BASH helpers:
 *   - scripts/ocellus-scan.sh          — Layer-A discovery + reputation refresh
 *   - scripts/ocellus-registry-check.sh — name+version reputation lookup for one server
 *
 * Deep analysis (Layer B — reading a skill's/server's actual code) is the
 * in-session agent's job, not the extension's.
 *
 * Requires: Ocellus Scout Cursor plugin installed.
 */
import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

import { DATA_SUBDIR, dataDir, dataFile, workspaceRoot } from './dataDir';
import { findHelper, REGISTRY_HELPER, SCAN_HELPER } from './helperDiscovery';
import { McpTreeProvider } from './providers/mcpTreeProvider';
import { SkillTreeProvider } from './providers/skillTreeProvider';
import { ToolLogTreeProvider, showToolLogPanel } from './providers/toolLogProvider';
import { TokenomicsTreeProvider } from './providers/tokenomicsProvider';
import { parseScanResults } from './scanResults';
import { CheckedServer, CheckedSkill } from './types';

const SCAN_RESULTS_FILE = 'scan-results.json';

/**
 * Absolute path to the workspace scan-results.json, or undefined when no
 * workspace folder is open. Resolved on demand because the workspace can change
 * at runtime (folder added/removed).
 */
function scanResultsPath(): string | undefined {
  return dataFile(SCAN_RESULTS_FILE);
}

/**
 * Ensure the workspace data dir exists with first-write hygiene: created 0700,
 * and seeded with a `.gitignore` of a single `*` so scan results, audit logs,
 * and tokenomics are NEVER committed into the user's repo. Never throws.
 */
function ensureDataDir(dir: string): void {
  try {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    }
    const gitignore = path.join(dir, '.gitignore');
    if (!fs.existsSync(gitignore)) {
      fs.writeFileSync(gitignore, '*\n', { mode: 0o600 });
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    outputChannel?.appendLine(`[Ocellus] Could not prepare data dir ${dir}: ${msg}`);
  }
}

// Filter secrets out of any helper stderr we echo to the output channel.
const SENSITIVE_PATTERN = /(?:key|token|secret|password)\s*[:=]/i;

const SCAN_HELPER_NOT_FOUND =
  'Ocellus scan helper not found. Install the Ocellus Scout Cursor plugin ' +
  '(~/.cursor/plugins/local/…). Showing the last cached scan, if any.';

let outputChannel: vscode.OutputChannel;
let scanInProgress = false;
const recheckInProgress = new Set<string>();
const runningProcesses = new Set<cp.ChildProcess>();

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  outputChannel = vscode.window.createOutputChannel('Ocellus');
  context.subscriptions.push(outputChannel);

  outputChannel.appendLine('[Ocellus] Ocellus Scout UI activating (pure consumer — no CLI)...');

  const scanHelper = findHelper(SCAN_HELPER);
  if (scanHelper) {
    outputChannel.appendLine(`[Ocellus] Scan helper: ${scanHelper}`);
  } else {
    outputChannel.appendLine('[Ocellus] Scan helper not found under ~/.cursor/plugins — refresh will be a no-op until the plugin is installed.');
  }

  const mcpProvider = new McpTreeProvider();
  const skillProvider = new SkillTreeProvider();
  const toolLogProvider = new ToolLogTreeProvider();
  const tokenomicsProvider = new TokenomicsTreeProvider();

  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('ocellus-mcp-servers', mcpProvider),
    vscode.window.registerTreeDataProvider('ocellus-skills', skillProvider),
    vscode.window.registerTreeDataProvider('ocellus-tool-log', toolLogProvider),
    vscode.window.registerTreeDataProvider('ocellus-tokenomics', tokenomicsProvider),
  );

  // Refresh — re-run the bundled bash scan helper, then re-read results.
  const refreshCmd = vscode.commands.registerCommand('ocellus.refresh', () => {
    triggerScan(mcpProvider, skillProvider);
  });

  const showToolLogCmd = vscode.commands.registerCommand('ocellus.showToolLog', () => {
    showToolLogPanel();
  });

  const refreshToolLogCmd = vscode.commands.registerCommand('ocellus.refreshToolLog', () => {
    toolLogProvider.refresh();
  });

  const refreshTokenomicsCmd = vscode.commands.registerCommand('ocellus.refreshTokenomics', () => {
    tokenomicsProvider.refresh();
  });

  // Right-click a skill: deep inspection is the agent's job. Surface guidance
  // to ask the agent to inspect it (Layer B) rather than spawning anything.
  const reanalyzeSkillCmd = vscode.commands.registerCommand(
    'ocellus.reanalyzeSkill',
    (item: { checkedSkill?: CheckedSkill }) => {
      const skill = item?.checkedSkill;
      if (!skill) return;
      guideAgentInspection(skill);
    },
  );

  // Right-click a pkg server: run the bash reputation helper (Layer A).
  const checkServerCmd = vscode.commands.registerCommand(
    'ocellus.checkServer',
    (item: { checkedServer?: CheckedServer }) => {
      const server = item?.checkedServer;
      if (!server) return;
      recheckServer(server, mcpProvider);
    },
  );

  context.subscriptions.push(
    refreshCmd, showToolLogCmd, refreshToolLogCmd, refreshTokenomicsCmd,
    reanalyzeSkillCmd, checkServerCmd,
  );

  // Tool log + tokenomics: fed by the hook JSONL, unchanged.
  toolLogProvider.refresh();
  tokenomicsProvider.refresh();
  context.subscriptions.push(toolLogProvider.watch());
  context.subscriptions.push(tokenomicsProvider.watch());

  // Data now lives inside the workspace (<workspace>/.cursor/ocellus/). With no
  // workspace folder open there is nowhere to read from — leave every panel on
  // its informational empty state rather than crashing.
  const scanPath = scanResultsPath();
  if (!scanPath) {
    outputChannel.appendLine('[Ocellus] No workspace folder open — panels show the empty state until a folder is opened.');
  } else if (fs.existsSync(scanPath)) {
    outputChannel.appendLine('[Ocellus] Loading cached scan results...');
    loadScanResults(mcpProvider, skillProvider);
  } else if (scanHelper) {
    outputChannel.appendLine('[Ocellus] No scan results found — running initial scan via bash helper...');
    triggerScan(mcpProvider, skillProvider);
  } else {
    outputChannel.appendLine('[Ocellus] No scan results and no scan helper — panels populate once the plugin is installed and has scanned.');
  }

  // Watch for scan-results updates (the plugin re-scans on session start).
  let scanWatcher = watchScanResults(mcpProvider, skillProvider);
  context.subscriptions.push(new vscode.Disposable(() => scanWatcher.dispose()));

  // The workspace data dir is derived from the first workspace folder, so a
  // change to the folder set (opened/closed/reordered) moves every data path.
  // Re-resolve: rebuild the scan watcher on the new folder, re-point the tool /
  // token providers, and reload from the new location.
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      const root = workspaceRoot();
      outputChannel.appendLine(
        `[Ocellus] Workspace folders changed — re-resolving data dir${root ? ` under ${root}` : ' (no folder open)'}.`,
      );
      scanWatcher.dispose();
      scanWatcher = watchScanResults(mcpProvider, skillProvider);

      // Tool + token providers watch the same workspace data dir — rebind them.
      toolLogProvider.rewatch();
      tokenomicsProvider.rewatch();

      const p = scanResultsPath();
      if (p && fs.existsSync(p)) {
        loadScanResults(mcpProvider, skillProvider);
      } else {
        // No data at the new location — clear the panels to the empty state.
        skillProvider.setSkills([]);
        mcpProvider.setServers([]);
      }
    }),
  );
}

/**
 * Read scan-results.json (schema v2) and populate the tree providers.
 */
function loadScanResults(
  mcpProvider: McpTreeProvider,
  skillProvider: SkillTreeProvider,
): void {
  const scanPath = scanResultsPath();
  if (!scanPath || !fs.existsSync(scanPath)) {
    outputChannel.appendLine('[Ocellus] No scan results found — waiting for plugin scan');
    return;
  }

  let data: unknown;
  let age = 0;
  try {
    const stat = fs.statSync(scanPath);
    age = Math.round((Date.now() - stat.mtimeMs) / 1000);
    data = JSON.parse(fs.readFileSync(scanPath, 'utf8'));
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    outputChannel.appendLine(`[Ocellus] Failed to read scan results: ${msg}`);
    return;
  }

  const parsed = parseScanResults(data);

  outputChannel.appendLine('');
  outputChannel.appendLine('[Ocellus] ── Loading scan results ──');
  outputChannel.appendLine(`[Ocellus]   Source:    ${scanPath}`);
  outputChannel.appendLine(`[Ocellus]   Schema:    v${parsed.schema_version ?? '?'}`);
  outputChannel.appendLine(`[Ocellus]   Scanned:   ${parsed.scanned_at ?? 'unknown'} (${age}s ago)`);
  outputChannel.appendLine(`[Ocellus]   Workspace: ${parsed.workspace ?? 'unknown'}`);

  skillProvider.setSkills(parsed.skills);
  mcpProvider.setServers(parsed.servers);

  outputChannel.appendLine(`[Ocellus]   Skills (${parsed.skills.length}):`);
  for (const s of parsed.skills) {
    const icon = s.assurance === 'unknown' ? '?'
      : s.riskLevel === 'CRITICAL' ? '✗'
      : s.riskLevel === 'HIGH' ? '⚠'
      : s.riskLevel === 'MEDIUM' ? '△' : '✓';
    const vulns = s.vulnerabilities.length ? ` (${s.vulnerabilities.length} vulns)` : '';
    outputChannel.appendLine(`[Ocellus]     ${icon} ${s.skillName} — ${s.riskLevel}${vulns} [${s.assurance}]`);
  }

  outputChannel.appendLine(`[Ocellus]   MCP Servers (${parsed.servers.length}):`);
  for (const s of parsed.servers) {
    const pkg = s.server.pkgName ? ` (${s.server.pkgName})` : '';
    outputChannel.appendLine(`[Ocellus]     · ${s.server.name}${pkg} — ${s.riskLevel} [${s.assurance}]`);
  }

  outputChannel.appendLine('[Ocellus]   ──────────────────────────');
  outputChannel.appendLine(`[Ocellus]   Total: ${parsed.summary.skills} skills, ${parsed.summary.servers} servers`);
  if (parsed.summary.high_or_critical > 0) {
    outputChannel.appendLine(`[Ocellus]   ⚠ ${parsed.summary.high_or_critical} high/critical risk item(s)`);
  } else {
    outputChannel.appendLine('[Ocellus]   ✓ No high/critical risk items');
  }
  outputChannel.appendLine('');
}

/**
 * Watch scan-results.json for changes and reload tree providers.
 */
function watchScanResults(
  mcpProvider: McpTreeProvider,
  skillProvider: SkillTreeProvider,
): vscode.Disposable {
  const dir = dataDir();
  if (!dir) {
    // No workspace folder — nothing to watch. Return a no-op disposable.
    return new vscode.Disposable(() => { /* nothing to dispose */ });
  }
  ensureDataDir(dir);

  // A normal workspace file watcher: the data dir lives under the workspace
  // folder, so a RelativePattern rooted at it matches scan-results.json writes.
  const pattern = new vscode.RelativePattern(vscode.Uri.file(dir), 'scan-results.json');
  const watcher = vscode.workspace.createFileSystemWatcher(pattern);
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  const reload = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      outputChannel.appendLine('[Ocellus] Scan results updated — reloading');
      loadScanResults(mcpProvider, skillProvider);
    }, 500);
  };

  watcher.onDidChange(reload);
  watcher.onDidCreate(reload);

  return new vscode.Disposable(() => {
    watcher.dispose();
    if (debounceTimer) clearTimeout(debounceTimer);
  });
}

/**
 * Trigger a fresh Layer-A scan via the bundled bash helper, then reload.
 *
 * If the helper isn't found, show an informational (not error) message and
 * still render whatever scan-results.json already exists.
 */
function triggerScan(
  mcpProvider: McpTreeProvider,
  skillProvider: SkillTreeProvider,
): void {
  const workspaceRootDir = workspaceRoot();
  if (!workspaceRootDir) {
    outputChannel.appendLine('[Ocellus] Scan requested with no workspace folder open — nothing to scan.');
    vscode.window.showInformationMessage(
      'Ocellus: open a workspace folder to scan. Data is stored per-workspace under .cursor/ocellus/.',
    );
    return;
  }

  const helper = findHelper(SCAN_HELPER);
  if (!helper) {
    outputChannel.appendLine('[Ocellus] Scan helper not found — rendering cached results only.');
    vscode.window.showInformationMessage(SCAN_HELPER_NOT_FOUND);
    const p = scanResultsPath();
    if (p && fs.existsSync(p)) {
      loadScanResults(mcpProvider, skillProvider);
    }
    return;
  }

  if (scanInProgress) return;
  scanInProgress = true;

  // Seed the data dir + .gitignore so the helper's first write lands in a dir
  // that will never be committed into the user's repo.
  const dir = dataDir();
  if (dir) ensureDataDir(dir);

  // The helper writes into <workspace>/.cursor/ocellus/, so pass the workspace.
  const args = [helper, '--workspace', workspaceRootDir];

  const startTime = Date.now();
  outputChannel.appendLine('');
  outputChannel.appendLine('[Ocellus] ── Starting workspace scan (bash helper) ──');
  outputChannel.appendLine(`[Ocellus]   Helper:    ${helper}`);
  outputChannel.appendLine(`[Ocellus]   Workspace: ${workspaceRootDir}`);
  outputChannel.show(false);

  const proc = cp.spawn('bash', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  runningProcesses.add(proc);

  proc.stderr?.on('data', (d: Buffer) => {
    const text = d.toString().trim();
    if (!text) return;
    for (const line of text.split('\n')) {
      if (SENSITIVE_PATTERN.test(line)) continue;
      outputChannel.appendLine(`[Ocellus]   ${line}`);
    }
  });

  proc.on('error', (err) => {
    outputChannel.appendLine(`[Ocellus]   spawn error: ${err.message}`);
    scanInProgress = false;
    runningProcesses.delete(proc);
  });

  proc.on('close', (code) => {
    scanInProgress = false;
    runningProcesses.delete(proc);
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    // The helper writes scan-results.json itself; reload regardless of exit
    // code so a partial/failed scan still surfaces whatever landed on disk
    // (unknown states render as warnings, never as clean).
    if (code === 0) {
      outputChannel.appendLine(`[Ocellus]   Scan completed in ${elapsed}s`);
    } else {
      outputChannel.appendLine(`[Ocellus]   Scan helper exited ${code} after ${elapsed}s — rendering whatever was written`);
    }
    loadScanResults(mcpProvider, skillProvider);
  });
}

/**
 * Re-check a single MCP server's reputation via the bundled bash helper
 * (Layer A). Local/remote servers have no name+version to look up — for those
 * we point the user at agent inspection instead.
 */
function recheckServer(
  cs: CheckedServer,
  mcpProvider: McpTreeProvider,
): void {
  const { name, kind, pkgName, pkgVersion } = cs.server;

  if (!pkgName || (kind !== 'pypi' && kind !== 'npm' && kind !== 'cargo' && kind !== 'go')) {
    vscode.window.showInformationMessage(
      `${name} is a ${kind} server — no package to look up. Ask the agent to inspect it (Layer B).`,
    );
    return;
  }

  const helper = findHelper(REGISTRY_HELPER);
  if (!helper) {
    vscode.window.showInformationMessage(
      'Registry-check helper not found. Install the Ocellus Scout Cursor plugin to enable reputation lookups.',
    );
    return;
  }

  if (recheckInProgress.has(name)) return;
  recheckInProgress.add(name);

  // Honor the version pinned in the MCP config. Without it the reputation
  // lookup can only speak to the latest analyzed release, not this artifact.
  const args = [helper, '--name', pkgName, '--ecosystem', kind];
  if (pkgVersion) args.push('--version', pkgVersion);
  outputChannel.appendLine(
    `[Ocellus] Reputation check: ${name} (${pkgName}${pkgVersion ? `@${pkgVersion}` : ' @latest'})`,
  );

  mcpProvider.updateServer({ ...cs, loading: true });

  const proc = cp.spawn('bash', args, { stdio: ['ignore', 'pipe', 'pipe'] });
  runningProcesses.add(proc);
  let stdout = '';
  proc.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
  proc.stderr?.on('data', (d: Buffer) => {
    const text = d.toString().trim();
    if (text && !SENSITIVE_PATTERN.test(text)) {
      outputChannel.appendLine(`[Ocellus]   ${text}`);
    }
  });

  proc.on('error', (err) => {
    outputChannel.appendLine(`[Ocellus]   spawn error: ${err.message}`);
    recheckInProgress.delete(name);
    runningProcesses.delete(proc);
    mcpProvider.updateServer({ ...cs, loading: false });
  });

  proc.on('close', (code) => {
    recheckInProgress.delete(name);
    runningProcesses.delete(proc);

    // The reputation helper returns a name+version match at best — that is
    // assurance "reputation", NEVER "verified". A failed/empty lookup stays
    // "unknown" and renders as a warning, never as clean.
    const updated = applyReputationResult(cs, stdout, code);
    outputChannel.appendLine(`[Ocellus]   ${name} → ${updated.riskLevel} [${updated.assurance}]`);
    mcpProvider.updateServer(updated);
  });
}

/**
 * Fold a `ocellus-registry-check.sh` JSON payload into a CheckedServer.
 * Exit codes: 0 = found/LOW, 1 = not in registry, 2 = found/risky, 3 = error.
 * Any missing/garbled result → assurance "unknown" (honesty rule).
 */
function applyReputationResult(cs: CheckedServer, stdout: string, code: number | null): CheckedServer {
  const base: CheckedServer = { ...cs, loading: false };
  const trimmed = stdout.trim();
  if (!trimmed) {
    return { ...base, assurance: 'unknown', riskLevel: 'UNKNOWN', registry: null };
  }
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return { ...base, assurance: 'unknown', riskLevel: 'UNKNOWN', registry: null };
  }

  // Errors (exit 3) or an explicit error field never downgrade to clean.
  if (code === 3 || typeof payload.error === 'string') {
    return { ...base, assurance: 'unknown', riskLevel: 'UNKNOWN', registry: null };
  }

  const reg = (payload.registry && typeof payload.registry === 'object'
    ? payload.registry
    : payload) as Record<string, unknown>;
  const known = reg.known === true || code === 0 || code === 2;
  const riskRaw = typeof reg.risk_level === 'string' ? reg.risk_level.toUpperCase() : 'UNKNOWN';
  const riskScore = typeof reg.risk_score === 'number' && Number.isFinite(reg.risk_score)
    ? reg.risk_score : null;

  if (!known) {
    // Confirmed "not in registry" — no reputation to speak of.
    return { ...base, assurance: 'unknown', riskLevel: 'UNKNOWN', registry: null };
  }

  return {
    ...base,
    assurance: 'reputation',
    riskLevel: riskRaw,
    registry: {
      known: true,
      risk_level: riskRaw,
      risk_score: riskScore,
      match_type: typeof reg.match_type === 'string' ? reg.match_type : 'name_version',
      latest_analyzed_version: null,
      reason: typeof reg.reason === 'string' ? reg.reason : null,
      hash: typeof reg.hash === 'string' ? reg.hash : null,
    },
  };
}

/**
 * A skill's deep inspection is the agent's job. Rather than spawn anything,
 * copy a ready-to-paste prompt and point the user at the agent.
 */
function guideAgentInspection(skill: CheckedSkill): void {
  const target = skill.path ? `"${skill.skillName}" (${skill.path})` : `"${skill.skillName}"`;
  const scanRel = `${DATA_SUBDIR}/${SCAN_RESULTS_FILE}`;
  const prompt = `Inspect the skill ${target} for prompt-injection and malicious behavior, ` +
    `then update the workspace ${scanRel} for it at assurance "inspected".`;

  outputChannel.appendLine(`[Ocellus] Skill inspection is agent-driven. Suggested prompt:\n[Ocellus]   ${prompt}`);

  vscode.window
    .showInformationMessage(
      `Deep skill analysis is the agent's job. Ask the Cursor agent to inspect ${skill.skillName}.`,
      'Copy prompt',
    )
    .then((choice) => {
      if (choice === 'Copy prompt') {
        vscode.env.clipboard.writeText(prompt);
        vscode.window.showInformationMessage('Inspection prompt copied — paste it into the Cursor agent chat.');
      }
    });
}

export function deactivate(): void {
  for (const p of runningProcesses) {
    try { p.kill(); } catch { /* already exited */ }
  }
  runningProcesses.clear();
}
