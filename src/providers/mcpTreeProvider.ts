import * as vscode from 'vscode';

import { Assurance, CheckedServer, ServerKind } from '../types';

type McpTreeItem = McpServerItem | McpDetailItem | McpLinkItem | EmptyMcpItem;

export class McpTreeProvider implements vscode.TreeDataProvider<McpTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<McpTreeItem | undefined | null | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private servers: CheckedServer[] = [];

  setServers(servers: CheckedServer[]): void {
    this.servers = servers;
    this._onDidChangeTreeData.fire();
  }

  updateServer(server: CheckedServer): void {
    const idx = this.servers.findIndex((s) => s.server.name === server.server.name);
    if (idx >= 0) {
      this.servers[idx] = server;
    } else {
      this.servers.push(server);
    }
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: McpTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: McpTreeItem): McpTreeItem[] {
    if (!element) {
      if (this.servers.length === 0) {
        return [new EmptyMcpItem()];
      }
      return this.servers.map((s) => new McpServerItem(s));
    }
    if (element instanceof McpServerItem) {
      return buildDetailRows(element.checkedServer);
    }
    return [];
  }
}

// ---------------------------------------------------------------------------
// Assurance rendering (honesty guardrail)
// ---------------------------------------------------------------------------

/** Human-readable assurance label. NEVER emit "verified" for reputation. */
function assuranceLabel(a: Assurance): string {
  switch (a) {
    case 'inspected':
      return 'inspected';
    case 'reputation':
      return 'reputation';
    default:
      return 'unknown';
  }
}

/** True when the scan produced no usable answer — render as explicit warning. */
function isUnknown(cs: CheckedServer): boolean {
  return cs.assurance === 'unknown';
}

function latestVersionContext(cs: CheckedServer): string | undefined {
  const lav = cs.registry?.latest_analyzed_version;
  if (!lav || !lav.version) {
    return undefined;
  }
  const pinned = cs.server.pkgVersion;
  // If the pinned version differs from the latest analyzed one, surface both:
  // "vX unanalyzed · vY was HIGH".
  if (pinned && pinned !== lav.version) {
    return `v${pinned} unanalyzed · v${lav.version} was ${lav.risk_level}`;
  }
  return `v${lav.version} — ${lav.risk_level}`;
}

function buildDetailRows(cs: CheckedServer): McpTreeItem[] {
  const rows: McpTreeItem[] = [];

  // Assurance is always surfaced so the honesty semantics are visible.
  rows.push(new McpDetailItem(
    `Assurance: ${assuranceLabel(cs.assurance)}`,
    '',
    assuranceIcon(cs.assurance),
    assuranceTooltip(cs.assurance),
  ));

  if (isUnknown(cs)) {
    rows.push(new McpDetailItem(
      'Not found / lookup failed — result unknown',
      '',
      new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground')),
    ));
    if (cs.reason) {
      const item = new McpDetailItem(truncate(cs.reason), '', new vscode.ThemeIcon('note'));
      item.tooltip = cs.reason;
      rows.push(item);
    }
    return rows;
  }

  const reg = cs.registry;

  rows.push(new McpDetailItem(
    `Risk: ${cs.riskLevel}`,
    '',
    getRiskIcon(cs.riskLevel),
  ));

  if (reg && reg.risk_score !== null) {
    rows.push(new McpDetailItem(
      `Score: ${reg.risk_score.toFixed(1)}/10`,
      '',
      getRiskIcon(reg.risk_level),
    ));
  }

  // Latest-analyzed-version context ("vX unanalyzed · vY was HIGH")
  const lav = latestVersionContext(cs);
  if (lav) {
    const item = new McpDetailItem(lav, '', new vscode.ThemeIcon('versions'));
    item.tooltip = 'Registry has analyzed a different version than the one pinned in this workspace.';
    rows.push(item);
  }

  // Reason — single truncated line, full text on hover
  if (cs.reason) {
    const item = new McpDetailItem(truncate(cs.reason), '', new vscode.ThemeIcon('note'));
    item.tooltip = cs.reason;
    rows.push(item);
  }

  // Link to registry findings page — validate hex to prevent URL injection
  const hash = reg?.hash;
  if (hash && /^[0-9a-fA-F]{16,128}$/.test(hash)) {
    const url = `https://registry.ocellus.dev/ui/findings.html?hash=${encodeURIComponent(hash.toUpperCase())}`;
    rows.push(new McpLinkItem('View in Registry', url));
  }

  return rows;
}

function truncate(s: string): string {
  return s.length > 80 ? s.slice(0, 80) + '...' : s;
}

function assuranceIcon(a: Assurance): vscode.ThemeIcon {
  switch (a) {
    case 'inspected':
      // Agent read the actual code — the strongest free-tier signal.
      return new vscode.ThemeIcon('search', new vscode.ThemeColor('charts.blue'));
    case 'reputation':
      // Name+version match only — a reputation signal, NOT integrity.
      return new vscode.ThemeIcon('workspace-trusted', new vscode.ThemeColor('charts.purple'));
    default:
      return new vscode.ThemeIcon('question', new vscode.ThemeColor('problemsWarningIcon.foreground'));
  }
}

function assuranceTooltip(a: Assurance): string {
  switch (a) {
    case 'inspected':
      return 'Inspected: the in-session agent read the actual code (Layer B).';
    case 'reputation':
      return 'Reputation: name + version registry match only (Layer A). Not "verified" — no hash-integrity check.';
    default:
      return 'Unknown: not found, lookup failed, or scan failed. Not treated as clean.';
  }
}

function getRiskIcon(level: string): vscode.ThemeIcon {
  switch (level) {
    case 'LOW':
      return new vscode.ThemeIcon('pass', new vscode.ThemeColor('testing.iconPassed'));
    case 'MEDIUM':
      return new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground'));
    case 'HIGH':
    case 'CRITICAL':
      return new vscode.ThemeIcon('error', new vscode.ThemeColor('errorForeground'));
    default:
      return new vscode.ThemeIcon('question', new vscode.ThemeColor('problemsWarningIcon.foreground'));
  }
}

function getIcon(cs: CheckedServer): vscode.ThemeIcon {
  if (cs.loading) {
    return new vscode.ThemeIcon('loading~spin');
  }
  if (cs.error) {
    return new vscode.ThemeIcon('error', new vscode.ThemeColor('errorForeground'));
  }

  const { server } = cs;

  if (server.kind === 'local') {
    return new vscode.ThemeIcon('folder');
  }
  if (server.kind === 'remote') {
    return new vscode.ThemeIcon('globe');
  }

  // Unknown assurance is an explicit warning state — never clean.
  if (isUnknown(cs)) {
    return new vscode.ThemeIcon('question', new vscode.ThemeColor('problemsWarningIcon.foreground'));
  }

  return getRiskIcon(cs.riskLevel);
}

function getDescription(cs: CheckedServer): string {
  if (cs.loading) {
    return 'checking...';
  }
  if (cs.error) {
    return 'error — see tooltip';
  }

  const { server } = cs;

  if (server.kind === 'local') {
    return 'local — ask the agent to inspect';
  }
  if (server.kind === 'remote') {
    const url = server.url ?? server.rawConfig.url ?? '';
    return `remote${url ? ' · ' + url : ''}`;
  }

  if (isUnknown(cs)) {
    // Honest wording: the registry has no rating for this name+version. Avoid
    // "unverified" — verification (hash integrity) is a separate, reserved tier.
    return 'UNKNOWN · not in registry';
  }

  // Show risk + the assurance qualifier so "reputation" is never mistaken
  // for "verified".
  return `${cs.riskLevel} · ${assuranceLabel(cs.assurance)}`;
}

function buildTooltip(cs: CheckedServer): string {
  const { server, error } = cs;
  const lines: string[] = [`MCP Server: ${server.name}`];

  if (server.pkgName) {
    const ver = server.pkgVersion ? `@${server.pkgVersion}` : '';
    lines.push(`Package: ${server.pkgName}${ver}`);
  }
  if (server.rawConfig.command) {
    lines.push(`Command: ${server.rawConfig.command} ${(server.rawConfig.args ?? []).join(' ')}`.trim());
  }
  if (server.url || server.rawConfig.url) {
    lines.push(`URL: ${server.url ?? server.rawConfig.url}`);
  }

  lines.push('');
  lines.push(`Assurance: ${assuranceLabel(cs.assurance)}`);
  lines.push(assuranceTooltip(cs.assurance));

  if (error) {
    lines.push('', `Error: ${error}`);
    return lines.join('\n');
  }

  if (isUnknown(cs)) {
    lines.push('', 'Risk: UNKNOWN (not treated as clean)');
    if (cs.reason) {
      lines.push(`Reason: ${cs.reason}`);
    }
    return lines.join('\n');
  }

  const reg = cs.registry;
  lines.push('');
  lines.push(`Risk: ${cs.riskLevel}`);
  if (reg) {
    lines.push(`Known: ${reg.known ? 'Yes' : 'No'}`);
    if (reg.risk_score !== null) {
      lines.push(`Score: ${reg.risk_score.toFixed(1)}/10`);
    }
    if (reg.match_type) {
      lines.push(`Match: ${reg.match_type}`);
    }
    const lav = latestVersionContext(cs);
    if (lav) {
      lines.push(lav);
    }
  }
  if (cs.reason) {
    lines.push(`Reason: ${cs.reason}`);
  }

  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Tree items
// ---------------------------------------------------------------------------

class McpServerItem extends vscode.TreeItem {
  constructor(public readonly checkedServer: CheckedServer) {
    const { server } = checkedServer;
    // Pkg servers always expand (assurance row is always meaningful).
    const isPkg = server.kind !== 'local' && server.kind !== 'remote';
    super(
      server.name,
      isPkg
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );

    this.iconPath = getIcon(checkedServer);
    this.description = getDescription(checkedServer);
    this.tooltip = buildTooltip(checkedServer);
    this.contextValue = `mcpServer-${server.kind as ServerKind}`;
  }
}

class McpDetailItem extends vscode.TreeItem {
  constructor(label: string, description: string, icon: vscode.ThemeIcon, tooltip?: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = description;
    this.iconPath = icon;
    this.contextValue = 'mcpServerDetail';
    if (tooltip) {
      this.tooltip = tooltip;
    }
  }
}

class EmptyMcpItem extends vscode.TreeItem {
  constructor() {
    super('No MCP servers found', vscode.TreeItemCollapsibleState.None);
    this.description = 'Add servers to .cursor/mcp.json, then run Ocellus: Scan Workspace';
    this.iconPath = new vscode.ThemeIcon('info');
    this.contextValue = 'mcpEmpty';
  }
}

class McpLinkItem extends vscode.TreeItem {
  constructor(label: string, url: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon('link-external');
    this.contextValue = 'mcpServerLink';
    this.command = {
      command: 'vscode.open',
      title: 'Open in Browser',
      arguments: [vscode.Uri.parse(url)],
    };
  }
}
