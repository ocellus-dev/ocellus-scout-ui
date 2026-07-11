import * as fs from 'fs';

import * as vscode from 'vscode';

import { dataDir, dataFile } from '../dataDir';
import { escapeHtml } from '../utils';

export interface ToolEvent {
  server_name: string;
  tool_name: string;
  is_error: boolean;
  invoked_at: string;
}

const TOOL_LOG_FILE = 'tool-events.jsonl';

/** Absolute path to the workspace tool-events.jsonl, or undefined (no folder). */
function logPath(): string | undefined {
  return dataFile(TOOL_LOG_FILE);
}

const MAX_LOG_SIZE = 50 * 1024 * 1024; // 50 MB

function readEvents(last: number = 100): ToolEvent[] {
  const LOG_PATH = logPath();
  if (!LOG_PATH || !fs.existsSync(LOG_PATH)) {
    return [];
  }

  const stat = fs.statSync(LOG_PATH);
  if (stat.size > MAX_LOG_SIZE) {
    // File too large — read only the tail
    const fd = fs.openSync(LOG_PATH, 'r');
    const buf = Buffer.alloc(MAX_LOG_SIZE);
    fs.readSync(fd, buf, 0, MAX_LOG_SIZE, stat.size - MAX_LOG_SIZE);
    fs.closeSync(fd);
    // Skip the first partial line
    const raw = buf.toString('utf8');
    const firstNewline = raw.indexOf('\n');
    const content = firstNewline >= 0 ? raw.slice(firstNewline + 1) : raw;
    return parseEvents(content, last);
  }

  const content = fs.readFileSync(LOG_PATH, 'utf8');
  return parseEvents(content, last);
}

function parseEvents(content: string, last: number): ToolEvent[] {
  const events: ToolEvent[] = [];

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    try {
      const parsed = JSON.parse(trimmed) as Partial<ToolEvent>;
      // The log also contains lifecycle rows (e.g. {"event":"session_start"})
      // that have no tool context — rendering them produces "undefined /
      // Invalid Date" rows and crashes escapeHtml in the webview. Skip them.
      if (typeof parsed.tool_name !== 'string' || typeof parsed.invoked_at !== 'string') {
        continue;
      }
      events.push({
        server_name: typeof parsed.server_name === 'string' ? parsed.server_name : '',
        tool_name: parsed.tool_name,
        is_error: !!parsed.is_error,
        invoked_at: parsed.invoked_at,
      });
    } catch {
      // skip malformed lines
    }
  }

  return events.slice(-last);
}

/**
 * Tree data provider for tool invocation log.
 * Shows recent tool calls from <workspace>/.cursor/ocellus/tool-events.jsonl.
 */
export class ToolLogTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined | null | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private events: ToolEvent[] = [];
  private watcher: vscode.FileSystemWatcher | undefined;

  /** Start watching the JSONL file for changes and auto-refresh. */
  watch(): vscode.Disposable {
    const dir = dataDir();
    if (dir) {
      // A RelativePattern rooted at the workspace data dir — a normal workspace
      // file watcher now that the log lives inside the workspace folder.
      this.watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(dir), TOOL_LOG_FILE),
      );
      const cb = () => this.refresh();
      this.watcher.onDidChange(cb);
      this.watcher.onDidCreate(cb);
    }
    // Wrap in a stable disposable so a later rewatch() can swap the underlying
    // watcher without the caller re-subscribing.
    return new vscode.Disposable(() => this.watcher?.dispose());
  }

  /** Tear down the current watcher and re-bind to the (new) workspace data dir. */
  rewatch(): void {
    this.watcher?.dispose();
    this.watcher = undefined;
    const dir = dataDir();
    if (dir) {
      this.watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(dir), TOOL_LOG_FILE),
      );
      const cb = () => this.refresh();
      this.watcher.onDidChange(cb);
      this.watcher.onDidCreate(cb);
    }
    this.refresh();
  }

  refresh(): void {
    this.events = readEvents(200);
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): vscode.TreeItem[] {
    if (this.events.length === 0) {
      return [new EmptyLogItem()];
    }

    // Show newest first
    return [...this.events].reverse().map((e) => new ToolLogItem(e));
  }
}

class ToolLogItem extends vscode.TreeItem {
  constructor(public readonly event: ToolEvent) {
    super(`${event.tool_name}`, vscode.TreeItemCollapsibleState.None);

    this.description = formatTime(event.invoked_at);
    this.tooltip = buildTooltip(event);
    this.contextValue = 'toolLogEntry';

    if (event.is_error) {
      this.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('errorForeground'));
    } else {
      this.iconPath = new vscode.ThemeIcon('symbol-event', new vscode.ThemeColor('foreground'));
    }
  }
}

class EmptyLogItem extends vscode.TreeItem {
  constructor() {
    super('No tool events recorded', vscode.TreeItemCollapsibleState.None);
    const p = logPath();
    this.description = p && fs.existsSync(p)
      ? 'Log file is empty'
      : 'Install the Ocellus Scout Cursor plugin to start logging';
    this.iconPath = new vscode.ThemeIcon('info');
    this.contextValue = 'toolLogEmpty';
  }
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return iso;
  }
}

function buildTooltip(event: ToolEvent): string {
  const lines = [
    `Server: ${event.server_name}`,
    `Tool: ${event.tool_name}`,
    `Time: ${event.invoked_at}`,
    `Error: ${event.is_error ? 'Yes' : 'No'}`,
  ];
  return lines.join('\n');
}

/**
 * Webview panel showing a richer table view of the tool log.
 */
export function showToolLogPanel(): void {
  const panel = vscode.window.createWebviewPanel(
    'ocellus.toolLog',
    'Ocellus: Tool Usage Log',
    vscode.ViewColumn.One,
    {},
  );

  const events = readEvents(500);
  panel.webview.html = buildToolLogHtml(events);
}

function buildToolLogHtml(events: ToolEvent[]): string {
  const rows = [...events]
    .reverse()
    .map((e) => {
      const errorBadge = e.is_error
        ? '<span style="color:var(--vscode-errorForeground)">ERROR</span>'
        : '<span style="opacity:0.5">ok</span>';
      return `<tr>
        <td>${escapeHtml(e.invoked_at)}</td>
        <td>${escapeHtml(e.server_name)}</td>
        <td>${escapeHtml(e.tool_name)}</td>
        <td>${errorBadge}</td>
      </tr>`;
    })
    .join('\n');

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline';">
  <style>
    body {
      font-family: var(--vscode-editor-font-family, monospace);
      padding: 16px;
      color: var(--vscode-foreground);
    }
    h2 { font-size: 1.2em; margin-bottom: 12px; }
    table { width: 100%; border-collapse: collapse; }
    th, td {
      text-align: left;
      padding: 6px 12px;
      border-bottom: 1px solid var(--vscode-widget-border, #333);
    }
    th {
      background: var(--vscode-editor-background);
      position: sticky;
      top: 0;
      font-weight: 600;
    }
    tr:hover { background: var(--vscode-list-hoverBackground); }
    .empty {
      text-align: center;
      padding: 32px;
      opacity: 0.6;
    }
  </style>
</head>
<body>
  <h2>Tool Usage Log (${events.length} events)</h2>
  ${events.length === 0
    ? '<p class="empty">No tool events recorded. Install the Ocellus Scout Cursor plugin to start logging.</p>'
    : `<table>
    <thead><tr><th>Time</th><th>Server</th><th>Tool</th><th>Status</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`}
</body>
</html>`;
}

