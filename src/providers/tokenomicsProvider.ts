import * as fs from 'fs';

import * as vscode from 'vscode';

import { dataDir, dataFile } from '../dataDir';

/**
 * Token usage event from <workspace>/.cursor/ocellus/token-events.jsonl.
 */
export interface TokenEvent {
  snapshot_type: 'tool_use' | 'commit';
  model?: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_creation_tokens: number;
  tool_name?: string;
  server_name?: string;
  user_email?: string;
  git_branch?: string;
  git_commit_head?: string;
  commit_hash?: string;
  commit_msg?: string;
  author_email?: string;
  files_changed?: number;
  lines_added?: number;
  lines_deleted?: number;
  tool_count?: number;
  event_at: string;
}

const TOKEN_LOG_FILE = 'token-events.jsonl';

/** Absolute path to the workspace token-events.jsonl, or undefined (no folder). */
function tokenLogPath(): string | undefined {
  return dataFile(TOKEN_LOG_FILE);
}

const MAX_LOG_SIZE = 50 * 1024 * 1024; // 50 MB

// Token counts under Cursor come from a chars/4 heuristic, not the API —
// every number in this panel is an estimate.
const ESTIMATE_NOTE =
  'Estimated — under Cursor, token counts are derived from a chars/4 heuristic and costs from published per-model pricing.';

function readTokenEvents(last: number = 500): TokenEvent[] {
  const TOKEN_LOG_PATH = tokenLogPath();
  if (!TOKEN_LOG_PATH || !fs.existsSync(TOKEN_LOG_PATH)) {
    return [];
  }

  const stat = fs.statSync(TOKEN_LOG_PATH);
  let content: string;

  if (stat.size > MAX_LOG_SIZE) {
    const fd = fs.openSync(TOKEN_LOG_PATH, 'r');
    const buf = Buffer.alloc(MAX_LOG_SIZE);
    fs.readSync(fd, buf, 0, MAX_LOG_SIZE, stat.size - MAX_LOG_SIZE);
    fs.closeSync(fd);
    const raw = buf.toString('utf8');
    const firstNewline = raw.indexOf('\n');
    content = firstNewline >= 0 ? raw.slice(firstNewline + 1) : raw;
  } else {
    content = fs.readFileSync(TOKEN_LOG_PATH, 'utf8');
  }

  const events: TokenEvent[] = [];
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      events.push(JSON.parse(trimmed) as TokenEvent);
    } catch {
      // skip malformed lines
    }
  }
  return events.slice(-last);
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + 'M';
  if (n >= 1_000) return (n / 1_000).toFixed(1) + 'K';
  return n.toLocaleString();
}

function fmtCost(n: number): string {
  return '$' + n.toFixed(2);
}

// Pricing per million tokens (input / output)
const MODEL_PRICING: Record<string, { input: number; output: number }> = {
  'claude-sonnet-4-20250514': { input: 3.0, output: 15.0 },
  'claude-opus-4-20250514':   { input: 15.0, output: 75.0 },
  'claude-haiku-3-5-20241022':{ input: 0.8, output: 4.0 },
  'claude-sonnet-4':          { input: 3.0, output: 15.0 },
  'claude-opus-4':            { input: 15.0, output: 75.0 },
  'claude-haiku-4-5':         { input: 0.8, output: 4.0 },
  'claude-3-5-sonnet':        { input: 3.0, output: 15.0 },
  'claude-3-5-haiku':         { input: 0.8, output: 4.0 },
  // Cursor default model — uses Sonnet-class pricing as baseline estimate
  'cursor-default':           { input: 3.0, output: 15.0 },
};
const DEFAULT_PRICING = { input: 3.0, output: 15.0 };

function estimateCost(model: string | undefined, input: number, output: number, cacheRead: number, cacheCreate: number): number {
  const p = MODEL_PRICING[model || ''] || DEFAULT_PRICING;
  return (input / 1e6) * p.input
       + (output / 1e6) * p.output
       + (cacheRead / 1e6) * p.input * 0.1
       + (cacheCreate / 1e6) * p.input * 1.25;
}

interface BreakdownEntry { tokens: number; cost: number; count: number; }

interface AggSummary {
  totalInput: number;
  totalOutput: number;
  totalCacheRead: number;
  totalCacheCreate: number;
  totalCost: number;
  commitCount: number;
  commits: TokenEvent[];
  modelBreakdown: Map<string, { input: number; output: number; cost: number }>;
  userBreakdown: Map<string, BreakdownEntry>;
  toolBreakdown: Map<string, BreakdownEntry>;
}

function aggregate(events: TokenEvent[]): AggSummary {
  // Only sum tool_use events for totals — commit events duplicate the same tokens
  let totalInput = 0, totalOutput = 0, totalCacheRead = 0, totalCacheCreate = 0;
  let totalCost = 0;
  const commits: TokenEvent[] = [];
  const seenCommits = new Set<string>();
  const modelBreakdown = new Map<string, { input: number; output: number; cost: number }>();
  const userBreakdown = new Map<string, BreakdownEntry>();
  const toolBreakdown = new Map<string, BreakdownEntry>();

  for (const e of events) {
    if (e.snapshot_type === 'commit') {
      // The pre-commit hook runs BEFORE the commit exists, so commit events
      // carry no commit_hash/commit_msg — accept hash-less events and dedupe
      // by timestamp+branch instead. Keep hash dedupe for future writers.
      const key = e.commit_hash || `${e.event_at}|${e.git_branch || ''}`;
      if (!seenCommits.has(key)) {
        seenCommits.add(key);
        commits.push(e);
      }
      continue; // don't double-count commit tokens in totals
    }

    const inp = e.input_tokens || 0;
    const out = e.output_tokens || 0;
    const cr = e.cache_read_tokens || 0;
    const cc = e.cache_creation_tokens || 0;
    const tokens = inp + out + cr + cc;
    const cost = estimateCost(e.model, inp, out, cr, cc);

    totalInput += inp;
    totalOutput += out;
    totalCacheRead += cr;
    totalCacheCreate += cc;
    totalCost += cost; // per-event model pricing — matches the By-Model breakdown

    // Model breakdown
    const model = e.model || 'unknown';
    const me = modelBreakdown.get(model) || { input: 0, output: 0, cost: 0 };
    me.input += inp;
    me.output += out;
    me.cost += cost;
    modelBreakdown.set(model, me);

    // User breakdown
    const user = e.user_email || e.author_email || 'unknown';
    if (user && user !== 'unknown') {
      const ue = userBreakdown.get(user) || { tokens: 0, cost: 0, count: 0 };
      ue.tokens += tokens;
      ue.cost += cost;
      ue.count += 1;
      userBreakdown.set(user, ue);
    }

    // Tool breakdown (server:tool)
    const toolKey = e.server_name && e.server_name !== 'cursor-agent'
      ? `${e.server_name}:${e.tool_name || '?'}`
      : e.tool_name || '?';
    const te = toolBreakdown.get(toolKey) || { tokens: 0, cost: 0, count: 0 };
    te.tokens += tokens;
    te.cost += cost;
    te.count += 1;
    toolBreakdown.set(toolKey, te);
  }

  return { totalInput, totalOutput, totalCacheRead, totalCacheCreate, totalCost, commitCount: commits.length, commits, modelBreakdown, userBreakdown, toolBreakdown };
}

/**
 * Tree data provider for Tokenomics in the Ocellus sidebar.
 * Reads from <workspace>/.cursor/ocellus/token-events.jsonl (same source the
 * relay flushes to platform).
 */
export class TokenomicsTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined | null | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private summary: AggSummary | null = null;
  private watcher: vscode.FileSystemWatcher | undefined;

  /** Start watching the token events JSONL file for changes and auto-refresh. */
  watch(): vscode.Disposable {
    const dir = dataDir();
    if (dir) {
      // A RelativePattern rooted at the workspace data dir — a normal workspace
      // file watcher now that the log lives inside the workspace folder.
      this.watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(dir), TOKEN_LOG_FILE),
      );
      const cb = () => this.refresh();
      this.watcher.onDidChange(cb);
      this.watcher.onDidCreate(cb);
    }
    // Stable disposable so rewatch() can swap the underlying watcher.
    return new vscode.Disposable(() => this.watcher?.dispose());
  }

  /** Tear down the current watcher and re-bind to the (new) workspace data dir. */
  rewatch(): void {
    this.watcher?.dispose();
    this.watcher = undefined;
    const dir = dataDir();
    if (dir) {
      this.watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(dir), TOKEN_LOG_FILE),
      );
      const cb = () => this.refresh();
      this.watcher.onDidChange(cb);
      this.watcher.onDidCreate(cb);
    }
    this.refresh();
  }

  refresh(): void {
    const events = readTokenEvents(2000);
    this.summary = events.length > 0 ? aggregate(events) : null;
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
    if (!this.summary) {
      return [new EmptyTokenomicsItem()];
    }

    // Top-level: show summary + expandable sections
    if (!element) {
      return this._buildTopLevel(this.summary);
    }

    // Children of expandable sections
    if (element instanceof SectionItem) {
      return element.getChildren();
    }

    return [];
  }

  private _buildTopLevel(s: AggSummary): vscode.TreeItem[] {
    const totalTokens = s.totalInput + s.totalOutput + s.totalCacheRead + s.totalCacheCreate;
    const items: vscode.TreeItem[] = [];

    // Summary KPIs — color-coded icons. Token/cost figures are estimates.
    items.push(new ColorStatItem('Total Tokens (est.)', `~${fmtTokens(totalTokens)}`, 'symbol-number', 'charts.blue', ESTIMATE_NOTE));
    items.push(new ColorStatItem('Estimated Cost', `~${fmtCost(s.totalCost)}`, 'credit-card', 'charts.green', ESTIMATE_NOTE));
    items.push(new ColorStatItem('Commits', s.commitCount.toString(), 'git-commit', 'charts.purple'));

    if (s.commitCount > 0) {
      items.push(new ColorStatItem('Tokens / Commit (est.)', `~${fmtTokens(Math.round(totalTokens / s.commitCount))}`, 'graph-line', 'charts.orange', ESTIMATE_NOTE));
    }

    // Expandable: Recent Commits
    if (s.commits.length > 0) {
      items.push(new SectionItem(
        'Recent Commits',
        'git-merge',
        s.commits.slice(-20).reverse().map((c) => new CommitItem(c)),
        'gitDecoration.addedResourceForeground',
      ));
    }

    // Expandable: By Model
    if (s.modelBreakdown.size > 0) {
      const modelItems: vscode.TreeItem[] = [];
      const sorted = [...s.modelBreakdown.entries()].sort((a, b) => b[1].cost - a[1].cost);
      for (const [model, data] of sorted) {
        const short = model.replace('claude-', '').replace(/-20\d{6}$/, '');
        modelItems.push(new ColorStatItem(short, fmtCost(data.cost), 'hubot', 'charts.blue'));
      }
      items.push(new SectionItem('By Model', 'server-process', modelItems, 'charts.purple'));
    }

    // Expandable: By User
    if (s.userBreakdown.size > 0) {
      const userItems: vscode.TreeItem[] = [];
      const sorted = [...s.userBreakdown.entries()].sort((a, b) => b[1].tokens - a[1].tokens);
      for (const [user, data] of sorted) {
        const short = user.split('@')[0].split('.')[0]; // show first name only
        userItems.push(new ColorStatItem(short, `tk:${fmtTokens(data.tokens)} ${fmtCost(data.cost)} (${data.count} calls)`, 'account', 'charts.orange'));
      }
      items.push(new SectionItem('By User', 'organization', userItems, 'charts.orange'));
    }

    // Expandable: Top Tools
    if (s.toolBreakdown.size > 0) {
      const toolItems: vscode.TreeItem[] = [];
      const sorted = [...s.toolBreakdown.entries()].sort((a, b) => b[1].tokens - a[1].tokens).slice(0, 10);
      for (const [tool, data] of sorted) {
        toolItems.push(new ColorStatItem(tool, `tk:${fmtTokens(data.tokens)} ${fmtCost(data.cost)} (${data.count}x)`, 'tools', 'charts.yellow'));
      }
      items.push(new SectionItem('Top Tools', 'tools', toolItems, 'charts.yellow'));
    }

    return items;
  }
}

class ColorStatItem extends vscode.TreeItem {
  constructor(label: string, detail: string, icon: string, color: string, tooltip?: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = detail;
    this.iconPath = new vscode.ThemeIcon(icon, new vscode.ThemeColor(color));
    this.contextValue = 'tokenomicsStat';
    if (tooltip) {
      this.tooltip = tooltip;
    }
  }
}

class SectionItem extends vscode.TreeItem {
  private children: vscode.TreeItem[];

  constructor(label: string, icon: string, children: vscode.TreeItem[], color?: string) {
    super(label, vscode.TreeItemCollapsibleState.Collapsed);
    this.iconPath = color
      ? new vscode.ThemeIcon(icon, new vscode.ThemeColor(color))
      : new vscode.ThemeIcon(icon);
    this.children = children;
    this.contextValue = 'tokenomicsSection';
  }

  getChildren(): vscode.TreeItem[] {
    return this.children;
  }
}

class CommitItem extends vscode.TreeItem {
  constructor(event: TokenEvent) {
    const hash = (event.commit_hash || '').substring(0, 7);
    const msg = (event.commit_msg || '').substring(0, 30);
    const tokens = (event.input_tokens || 0) + (event.output_tokens || 0)
                 + (event.cache_read_tokens || 0) + (event.cache_creation_tokens || 0);
    const cost = estimateCost(event.model, event.input_tokens || 0, event.output_tokens || 0, event.cache_read_tokens || 0, event.cache_creation_tokens || 0);

    // Label: "ebI0tbA Hello world" when a hash exists; the pre-commit hook
    // writes hash-less events, so fall back to "<branch> @ <time>".
    const label = hash
      ? `${hash} ${msg}`.trim()
      : msg || `${event.git_branch || 'unknown branch'} @ ${fmtEventTime(event.event_at)}`;
    super(label, vscode.TreeItemCollapsibleState.None);

    this.description = `tk:${fmtTokens(tokens)} ${fmtCost(cost)}`;
    // Color commits by cost: green (<$0.05), yellow (<$0.50), red (>=$0.50)
    const commitColor = cost >= 0.50 ? 'errorForeground'
      : cost >= 0.05 ? 'problemsWarningIcon.foreground'
      : 'gitDecoration.addedResourceForeground';
    this.iconPath = new vscode.ThemeIcon('git-commit', new vscode.ThemeColor(commitColor));
    this.contextValue = 'tokenomicsCommit';

    const loc = (event.lines_added || 0) + (event.lines_deleted || 0);
    const lines = [
      event.commit_hash ? `Commit:  ${event.commit_hash}` : '',
      event.commit_msg ? `Message: ${event.commit_msg}` : '',
      `Branch:  ${event.git_branch || 'unknown'}`,
      `Time:    ${event.event_at || 'unknown'}`,
      `Author:  ${event.author_email || 'unknown'}`,
      '',
      `Files: ${event.files_changed || 0}  |  +${event.lines_added || 0} -${event.lines_deleted || 0}`,
      `Tokens: ~${fmtTokens(tokens)} (in:${fmtTokens(event.input_tokens || 0)} out:${fmtTokens(event.output_tokens || 0)})`,
      `Cost: ~${fmtCost(cost)} (estimated)`,
      loc > 0 ? `Efficiency: ~${fmtTokens(Math.round(tokens / loc))} tok/LOC` : '',
      `Model: ${event.model || 'unknown'}`,
      `Tools: ${event.tool_count || 0} calls`,
    ];
    this.tooltip = lines.filter(Boolean).join('\n');
  }
}

function fmtEventTime(iso: string | undefined): string {
  if (!iso) return 'unknown time';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

class EmptyTokenomicsItem extends vscode.TreeItem {
  constructor() {
    super('No token data recorded', vscode.TreeItemCollapsibleState.None);
    const p = tokenLogPath();
    this.description = p && fs.existsSync(p)
      ? 'Waiting for tool invocations'
      : 'Install the Ocellus Scout Cursor plugin to start tracking';
    this.iconPath = new vscode.ThemeIcon('info');
    this.contextValue = 'tokenomicsEmpty';
  }
}
