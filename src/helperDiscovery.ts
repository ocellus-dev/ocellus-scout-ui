/**
 * Discovery of the Cursor plugin's bundled bash helpers.
 *
 * The extension is a pure consumer: it never spawns a Python CLI. Refresh and
 * server re-checks shell out to bash helpers shipped inside the installed
 * Cursor plugin, which live under:
 *
 *     ~/.cursor/plugins/local/<plugin>/scripts/<helper>.sh
 *
 * Cursor exposes no plugin-directory env var, so we walk the plugins tree to
 * find the helper by name (bounded depth, first match wins).
 *
 * This module is pure (fs/os/path only, no vscode) so it can be node-smoke
 * tested.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** Filename of the Layer-A discovery + reputation scan helper. */
export const SCAN_HELPER = 'ocellus-scan.sh';
/** Filename of the reputation (name+version) registry-lookup helper. */
export const REGISTRY_HELPER = 'ocellus-registry-check.sh';

/** Root under which Cursor installs local plugins. */
function pluginsRoot(): string {
  return path.join(os.homedir(), '.cursor', 'plugins');
}

/**
 * Locate a bundled helper by filename under ~/.cursor/plugins.
 *
 * Strategy:
 *   1. Fast path: check ~/.cursor/plugins/local/<*>/scripts/<name>.
 *   2. Fallback: bounded-depth walk of ~/.cursor/plugins for scripts/<name>.
 *
 * Returns the absolute path, or undefined if not found. Never throws.
 */
export function findHelper(name: string): string | undefined {
  const root = pluginsRoot();

  // 1. Fast path — the documented install location.
  const localDir = path.join(root, 'local');
  const fast = firstMatchInPluginDirs(localDir, name);
  if (fast) {
    return fast;
  }

  // 2. Fallback — bounded-depth walk (depth <= 4 dirs below plugins root).
  return walkForHelper(root, name, 4);
}

/** Check <base>/<child>/scripts/<name> for every immediate child of base. */
function firstMatchInPluginDirs(base: string, name: string): string | undefined {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const e of entries) {
    if (!e.isDirectory()) {
      continue;
    }
    const candidate = path.join(base, e.name, 'scripts', name);
    if (isReadableFile(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/** Bounded-depth DFS for a file literally named `scripts/<name>`. */
function walkForHelper(dir: string, name: string, depth: number): string | undefined {
  if (depth < 0) {
    return undefined;
  }
  // Direct hit at this level: <dir>/scripts/<name>
  const direct = path.join(dir, 'scripts', name);
  if (isReadableFile(direct)) {
    return direct;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name === 'node_modules' || e.name.startsWith('.git')) {
      continue;
    }
    const found = walkForHelper(path.join(dir, e.name), name, depth - 1);
    if (found) {
      return found;
    }
  }
  return undefined;
}

function isReadableFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}
