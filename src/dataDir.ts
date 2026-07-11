/**
 * Workspace-scoped data directory resolution.
 *
 * LOCATION MODEL: all data the plugin WRITES now lives inside the workspace at
 * <firstWorkspaceFolder>/.cursor/ocellus/ — NOT ~/.ocellus. macOS 26 blocks
 * agent-context writes into the home directory (EPERM) without a Full Disk
 * Access grant, but the workspace is fully in-context for Cursor, so writes
 * there succeed with no grant. This module is the single source of truth the
 * extension and every provider consult so they always agree on the path.
 *
 * The registry TRUST ANCHOR (~/.ocellus/config.yaml) is deliberately NOT read
 * here — a workspace must never be able to redirect reputation lookups. This
 * module only resolves the WRITE/READ location for scan results, tool events,
 * and token events.
 *
 * Pure except for the `vscode` import; kept tiny so it is trivial to reason
 * about.
 */
import * as path from 'path';

import * as vscode from 'vscode';

/** Directory name under the workspace root that holds all plugin data. */
export const DATA_SUBDIR = path.join('.cursor', 'ocellus');

/**
 * Absolute path to the first workspace folder, or undefined if none is open.
 * The extension is workspace-scoped: with no folder open there is nowhere to
 * read from, so callers must render the informational empty state instead.
 */
export function workspaceRoot(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

/**
 * Absolute path to <firstWorkspaceFolder>/.cursor/ocellus, or undefined when no
 * workspace folder is open. Never throws.
 */
export function dataDir(): string | undefined {
  const root = workspaceRoot();
  return root ? path.join(root, DATA_SUBDIR) : undefined;
}

/**
 * Absolute path to a named file inside the workspace data dir, or undefined
 * when no workspace folder is open.
 */
export function dataFile(name: string): string | undefined {
  const dir = dataDir();
  return dir ? path.join(dir, name) : undefined;
}
