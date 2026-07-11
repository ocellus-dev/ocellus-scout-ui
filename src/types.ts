export type Ecosystem = 'pypi' | 'npm' | 'cargo' | 'go';
export type ServerKind = Ecosystem | 'local' | 'remote';

/**
 * Assurance level from the schema-v2 scan-results.json (honesty guardrail).
 *   - "reputation" = name+version registry match only (Layer A, bash). NEVER "verified".
 *   - "inspected"  = the in-session agent read the actual code (Layer B).
 *   - "unknown"    = not found / lookup failed / scan failed. NEVER downgraded to LOW/clean.
 * The word "verified" is reserved for hash-integrity (enterprise/Shadow) and must
 * never be rendered for a name+version / reputation entry.
 */
export type Assurance = 'reputation' | 'inspected' | 'unknown';

export interface McpServerConfig {
  type?: string;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
}

export interface McpServer {
  /** Name as defined in mcp.json */
  name: string;
  /** Resolved type: an ecosystem (for registry check) or local/remote */
  kind: ServerKind;
  /** Resolved package name (undefined for local/remote) */
  pkgName?: string;
  /** Resolved package version (undefined if not pinned) */
  pkgVersion?: string;
  /** Remote server host/url (undefined for pkg/local) */
  url?: string;
  rawConfig: McpServerConfig;
}

/** A single analyzed version reference from the registry (name_version match). */
export interface AnalyzedVersion {
  version: string | null;
  risk_level: string;
  risk_score: number | null;
}

export interface RegistryInfo {
  known: boolean;
  risk_level: string;
  risk_score: number | null;
  match_type?: string | null;
  latest_analyzed_version?: AnalyzedVersion | null;
  reason?: string | null;
  hash?: string | null;
}

/**
 * A single MCP server entry, straight from the schema-v2 scan-results.json.
 */
export interface CheckedServer {
  server: McpServer;
  assurance: Assurance;
  riskLevel: string;
  reason?: string | null;
  registry?: RegistryInfo | null;
  error?: string;
  loading?: boolean;
}

export interface SkillVulnSummary {
  /** GHSA/CVE/OSV id */
  id: string;
  severity: string;
  summary: string;
}

/**
 * A single skill entry, straight from the schema-v2 scan-results.json.
 */
export interface CheckedSkill {
  skillName: string;
  path?: string | null;
  source?: string | null;
  assurance: Assurance;
  riskLevel: string;
  promptInjectionRisk?: string | null;
  vulnerabilities: SkillVulnSummary[];
  reason?: string | null;
  error?: string;
  loading?: boolean;
}

/** Parsed top-level scan-results.json (schema v2). */
export interface ScanResults {
  schema_version?: number;
  scanned_at?: string;
  workspace?: string;
  servers: CheckedServer[];
  skills: CheckedSkill[];
  summary: {
    skills: number;
    servers: number;
    high_or_critical: number;
  };
}
