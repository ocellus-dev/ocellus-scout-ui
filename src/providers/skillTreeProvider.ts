import * as vscode from 'vscode';

import { Assurance, CheckedSkill } from '../types';

type SkillTreeItem = SkillItem | SkillDetailItem | EmptySkillsItem;

export class SkillTreeProvider implements vscode.TreeDataProvider<SkillTreeItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<SkillTreeItem | undefined | null | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private skills: CheckedSkill[] = [];

  setSkills(skills: CheckedSkill[]): void {
    this.skills = skills;
    this._onDidChangeTreeData.fire();
  }

  getSkill(name: string): CheckedSkill | undefined {
    return this.skills.find((s) => s.skillName === name);
  }

  updateSkill(skill: CheckedSkill): void {
    const idx = this.skills.findIndex((s) => s.skillName === skill.skillName);
    if (idx >= 0) {
      this.skills[idx] = skill;
    } else {
      this.skills.push(skill);
    }
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: SkillTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: SkillTreeItem): SkillTreeItem[] {
    if (!element) {
      if (this.skills.length === 0) {
        return [new EmptySkillsItem()];
      }
      return this.skills.map((s) => new SkillItem(s));
    }

    if (element instanceof SkillItem) {
      return buildDetailItems(element.checkedSkill);
    }

    return [];
  }
}

// ---------------------------------------------------------------------------
// Assurance rendering (honesty guardrail)
// ---------------------------------------------------------------------------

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

function assuranceIcon(a: Assurance): vscode.ThemeIcon {
  switch (a) {
    case 'inspected':
      return new vscode.ThemeIcon('search', new vscode.ThemeColor('charts.blue'));
    case 'reputation':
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
      return 'Reputation: name + version registry match only (Layer A). Not "verified".';
    default:
      return 'Unknown: not inspected / lookup failed. Not treated as clean — ask the agent to inspect this skill.';
  }
}

function isUnknown(cs: CheckedSkill): boolean {
  return cs.assurance === 'unknown';
}

// ---------------------------------------------------------------------------
// Detail rows
// ---------------------------------------------------------------------------

function buildDetailItems(cs: CheckedSkill): SkillDetailItem[] {
  if (cs.loading) {
    return [new SkillDetailItem('loading~spin', 'Status', 'checking...')];
  }
  if (cs.error) {
    return [new SkillDetailItem('error', 'Error', cs.error, 'errorForeground')];
  }

  const items: SkillDetailItem[] = [];

  // Assurance row — always shown so honesty semantics are visible.
  const assIcon = cs.assurance === 'inspected' ? 'search'
    : cs.assurance === 'reputation' ? 'workspace-trusted' : 'question';
  const assColor = cs.assurance === 'inspected' ? 'charts.blue'
    : cs.assurance === 'reputation' ? 'charts.purple' : 'problemsWarningIcon.foreground';
  const assItem = new SkillDetailItem(assIcon, 'Assurance', assuranceLabel(cs.assurance), assColor);
  assItem.tooltip = assuranceTooltip(cs.assurance);
  items.push(assItem);

  if (isUnknown(cs)) {
    // Scan didn't produce an answer — explicit warning, never LOW/clean.
    items.push(new SkillDetailItem(
      'warning',
      'Status',
      'not inspected — result unknown',
      'problemsWarningIcon.foreground',
    ));
    items.push(new SkillDetailItem(
      'comment-discussion',
      'Next step',
      'Ask the agent to inspect this skill (deep analysis is the agent\'s job)',
      'charts.blue',
    ));
    if (cs.source) {
      items.push(new SkillDetailItem('folder', 'Source', cs.source));
    }
    if (cs.reason) {
      const r = new SkillDetailItem('note', 'Detail', cs.reason);
      r.tooltip = cs.reason;
      items.push(r);
    }
    return items;
  }

  // Risk level
  items.push(new SkillDetailItem(riskIconName(cs.riskLevel), 'Risk', cs.riskLevel, riskColor(cs.riskLevel)));

  // Prompt injection risk (null until the agent inspects — Layer B)
  if (cs.promptInjectionRisk) {
    const low = cs.promptInjectionRisk === 'low';
    items.push(new SkillDetailItem(
      low ? 'shield' : 'warning',
      'Injection Risk',
      cs.promptInjectionRisk,
      low ? 'testing.iconPassed' : 'problemsWarningIcon.foreground',
    ));
  }

  // Vulnerabilities
  if (cs.vulnerabilities.length > 0) {
    items.push(new SkillDetailItem('bug', 'Vulnerabilities', `${cs.vulnerabilities.length} found`, 'errorForeground'));
    for (const v of cs.vulnerabilities) {
      const sevColor = v.severity === 'CRITICAL' || v.severity === 'HIGH'
        ? 'errorForeground'
        : 'problemsWarningIcon.foreground';
      const detail = v.summary ? `${v.severity} — ${v.summary}` : v.severity;
      items.push(new SkillDetailItem('circle-filled', v.id, detail, sevColor));
    }
  } else if (cs.assurance === 'inspected') {
    items.push(new SkillDetailItem('pass', 'Vulnerabilities', 'None found', 'testing.iconPassed'));
  }

  if (cs.source) {
    items.push(new SkillDetailItem('folder', 'Source', cs.source));
  }

  if (cs.reason) {
    const r = new SkillDetailItem('note', 'Reason', cs.reason);
    r.tooltip = cs.reason;
    items.push(r);
  }

  return items;
}

// ---------------------------------------------------------------------------
// Parent skill row icon/description
// ---------------------------------------------------------------------------

function riskIconName(level: string): string {
  switch (level) {
    case 'LOW':
      return 'pass';
    case 'MEDIUM':
      return 'warning';
    case 'HIGH':
    case 'CRITICAL':
      return 'error';
    default:
      return 'question';
  }
}

function riskColor(level: string): string {
  switch (level) {
    case 'LOW':
      return 'testing.iconPassed';
    case 'MEDIUM':
      return 'problemsWarningIcon.foreground';
    case 'HIGH':
    case 'CRITICAL':
      return 'errorForeground';
    default:
      return 'problemsWarningIcon.foreground';
  }
}

function getIcon(cs: CheckedSkill): vscode.ThemeIcon {
  if (cs.loading) {
    return new vscode.ThemeIcon('loading~spin');
  }
  if (cs.error) {
    return new vscode.ThemeIcon('error', new vscode.ThemeColor('errorForeground'));
  }
  // Unknown assurance is an explicit warning state — never LOW/clean.
  if (isUnknown(cs)) {
    return new vscode.ThemeIcon('question', new vscode.ThemeColor('problemsWarningIcon.foreground'));
  }
  return new vscode.ThemeIcon(riskIconName(cs.riskLevel), new vscode.ThemeColor(riskColor(cs.riskLevel)));
}

function getDescription(cs: CheckedSkill): string {
  if (cs.loading) {
    return 'checking...';
  }
  if (cs.error) {
    return 'error';
  }
  if (isUnknown(cs)) {
    return 'UNKNOWN · not inspected';
  }
  return `${cs.riskLevel} · ${assuranceLabel(cs.assurance)}`;
}

function buildTooltip(cs: CheckedSkill): string {
  const lines: string[] = [`Skill: ${cs.skillName}`];
  if (cs.source) {
    lines.push(`Source: ${cs.source}`);
  }
  if (cs.path) {
    lines.push(`Path: ${cs.path}`);
  }
  lines.push('');
  lines.push(`Assurance: ${assuranceLabel(cs.assurance)}`);
  lines.push(assuranceTooltip(cs.assurance));
  lines.push('');
  if (isUnknown(cs)) {
    lines.push('Risk: UNKNOWN (not treated as clean)');
  } else {
    lines.push(`Risk: ${cs.riskLevel}`);
    if (cs.promptInjectionRisk) {
      lines.push(`Injection risk: ${cs.promptInjectionRisk}`);
    }
    if (cs.vulnerabilities.length > 0) {
      lines.push(`Vulnerabilities: ${cs.vulnerabilities.length}`);
    }
  }
  if (cs.reason) {
    lines.push('', `Reason: ${cs.reason}`);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Tree items
// ---------------------------------------------------------------------------

class SkillItem extends vscode.TreeItem {
  constructor(public readonly checkedSkill: CheckedSkill) {
    super(
      checkedSkill.skillName,
      checkedSkill.loading
        ? vscode.TreeItemCollapsibleState.None
        : vscode.TreeItemCollapsibleState.Collapsed,
    );

    this.iconPath = getIcon(checkedSkill);
    this.description = getDescription(checkedSkill);
    this.tooltip = buildTooltip(checkedSkill);
    this.contextValue = 'skill';
  }
}

class SkillDetailItem extends vscode.TreeItem {
  constructor(icon: string, label: string, detail: string, color?: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.description = detail;
    this.iconPath = color
      ? new vscode.ThemeIcon(icon, new vscode.ThemeColor(color))
      : new vscode.ThemeIcon(icon);
    this.contextValue = 'skillDetail';
  }
}

class EmptySkillsItem extends vscode.TreeItem {
  constructor() {
    super('No skills found', vscode.TreeItemCollapsibleState.None);
    this.description = 'Add skills to ~/.claude/skills or .cursor, then run Ocellus: Scan Workspace';
    this.iconPath = new vscode.ThemeIcon('info');
    this.contextValue = 'skillEmpty';
  }
}
