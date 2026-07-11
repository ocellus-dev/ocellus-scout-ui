/**
 * Parser for scan-results.json (schema v2 — the integration seam).
 *
 * This module is pure (no vscode/fs imports) so it can be node-smoke tested
 * against a fixture. It treats the JSON as untrusted: every field is coerced,
 * unknown/failed states are preserved as `assurance: "unknown"` and never
 * downgraded to LOW/clean, and the word "verified" is never synthesized here.
 */
import { AnalyzedVersion, Assurance, CheckedServer, CheckedSkill, RegistryInfo, ScanResults, ServerKind, SkillVulnSummary } from './types';

const VALID_KINDS = new Set<ServerKind>(['pypi', 'npm', 'cargo', 'go', 'local', 'remote']);
const VALID_ASSURANCE = new Set<Assurance>(['reputation', 'inspected', 'unknown']);
const VALID_RISK = new Set<string>(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL', 'UNKNOWN']);

function asString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function asStringOrNull(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

/** Coerce a possibly-string/possibly-garbage numeric into a finite number or null. */
function asNumberOrNull(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) {
    return v;
  }
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Normalize a risk level; anything unrecognized becomes UNKNOWN (never clean). */
function normRisk(v: unknown): string {
  const s = asString(v);
  if (s && VALID_RISK.has(s.toUpperCase())) {
    return s.toUpperCase();
  }
  return 'UNKNOWN';
}

/** Normalize assurance; anything unrecognized becomes 'unknown' (honesty rule). */
function normAssurance(v: unknown): Assurance {
  const s = asString(v);
  if (s && VALID_ASSURANCE.has(s.toLowerCase() as Assurance)) {
    return s.toLowerCase() as Assurance;
  }
  return 'unknown';
}

function parseAnalyzedVersion(v: unknown): AnalyzedVersion | null {
  if (!v || typeof v !== 'object') {
    return null;
  }
  const o = v as Record<string, unknown>;
  return {
    version: asStringOrNull(o.version),
    risk_level: normRisk(o.risk_level),
    risk_score: asNumberOrNull(o.risk_score),
  };
}

function parseRegistry(v: unknown): RegistryInfo | null {
  if (!v || typeof v !== 'object') {
    return null;
  }
  const o = v as Record<string, unknown>;
  return {
    known: o.known === true,
    risk_level: normRisk(o.risk_level),
    risk_score: asNumberOrNull(o.risk_score),
    match_type: asStringOrNull(o.match_type),
    latest_analyzed_version: parseAnalyzedVersion(o.latest_analyzed_version),
    reason: asStringOrNull(o.reason),
    hash: asStringOrNull(o.hash),
  };
}

function parseVulns(v: unknown): SkillVulnSummary[] {
  if (!Array.isArray(v)) {
    return [];
  }
  const out: SkillVulnSummary[] = [];
  for (const raw of v) {
    if (!raw || typeof raw !== 'object') {
      continue;
    }
    const o = raw as Record<string, unknown>;
    const id = asString(o.id) ?? asString(o.osv_id) ?? asString(o.ghsa_id);
    if (!id) {
      continue;
    }
    out.push({
      id,
      severity: (asString(o.severity) ?? 'UNKNOWN').toUpperCase(),
      summary: asString(o.summary) ?? '',
    });
  }
  return out;
}

function parseServer(raw: unknown): CheckedServer | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const s = raw as Record<string, unknown>;
  const name = asString(s.name);
  if (!name) {
    return null;
  }
  const kindRaw = asString(s.kind);
  const kind = (kindRaw && VALID_KINDS.has(kindRaw as ServerKind) ? kindRaw : 'local') as ServerKind;
  const pkgName = asString(s.pkg_name);
  const pkgVersion = asString(s.pkg_version);
  const url = asString(s.url);
  return {
    server: {
      name,
      kind,
      pkgName: pkgName || undefined,
      pkgVersion: pkgVersion || undefined,
      url: url || undefined,
      rawConfig: {
        command: asString(s.command) || undefined,
        url: url || undefined,
      },
    },
    assurance: normAssurance(s.assurance),
    riskLevel: normRisk(s.risk_level),
    reason: asStringOrNull(s.reason),
    registry: parseRegistry(s.registry),
  };
}

function parseSkill(raw: unknown): CheckedSkill | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const s = raw as Record<string, unknown>;
  const skillName = asString(s.name) ?? asString(s.skill_name);
  if (!skillName) {
    return null;
  }
  const injRaw = asString(s.prompt_injection_risk);
  const inj = injRaw && ['low', 'medium', 'high'].includes(injRaw.toLowerCase())
    ? injRaw.toLowerCase()
    : null;
  return {
    skillName,
    path: asStringOrNull(s.path),
    source: asStringOrNull(s.source),
    assurance: normAssurance(s.assurance),
    riskLevel: normRisk(s.risk_level),
    promptInjectionRisk: inj,
    vulnerabilities: parseVulns(s.vulnerabilities),
    reason: asStringOrNull(s.reason),
  };
}

/**
 * Parse the raw JSON object from scan-results.json into typed, sanitized
 * ScanResults. Never throws on malformed member entries — bad rows are dropped,
 * good rows survive. The caller is responsible for JSON.parse errors.
 */
export function parseScanResults(data: unknown): ScanResults {
  const obj = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;

  const rawServers = Array.isArray(obj.mcp_servers) ? obj.mcp_servers : [];
  const servers = rawServers
    .map(parseServer)
    .filter((s): s is CheckedServer => s !== null);

  const rawSkills = Array.isArray(obj.skills) ? obj.skills : [];
  const skills = rawSkills
    .map(parseSkill)
    .filter((s): s is CheckedSkill => s !== null);

  // Prefer the file's own summary counts, but sanitize them; fall back to
  // deriving from the parsed arrays.
  const rawSummary = (obj.summary && typeof obj.summary === 'object'
    ? obj.summary
    : {}) as Record<string, unknown>;
  const highOrCritical = asNumberOrNull(rawSummary.high_or_critical);
  const derivedHigh = [...servers, ...skills].filter(
    (e) => e.riskLevel === 'HIGH' || e.riskLevel === 'CRITICAL',
  ).length;

  return {
    schema_version: asNumberOrNull(obj.schema_version) ?? undefined,
    scanned_at: asString(obj.scanned_at),
    workspace: asString(obj.workspace),
    servers,
    skills,
    summary: {
      skills: asNumberOrNull(rawSummary.skills) ?? skills.length,
      servers: asNumberOrNull(rawSummary.servers) ?? servers.length,
      high_or_critical: highOrCritical !== null ? highOrCritical : derivedHigh,
    },
  };
}
