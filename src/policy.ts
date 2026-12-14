import type { FolderPolicy } from './config.js';
import { compilePattern, matchPattern, type CompiledPattern } from './matcher.js';
import { findPathsInside, findPathViolations, isInside } from './paths.js';
import { formatCommand } from './tokenize.js';
import { findPowerShellEscapes, isPowerShellCmdlet } from './windows.js';

export type AllowSource = 'config' | 'grant' | 'session' | 'once';

export type Decision =
  | { kind: 'allow'; source: AllowSource; pattern: string }
  | { kind: 'deny'; reason: string }
  | { kind: 'ask'; reason: string };

export interface ExtraGrants {
  permanent: readonly string[];
  session: readonly string[];
  once: readonly string[];
}

export interface EvaluateInput {
  folder: FolderPolicy;
  globalDeny: readonly CompiledPattern[];
  argv: readonly string[];
  cwd: string;
  grants?: ExtraGrants;
  /** Paths that commands may never reference (the server's own state directory). */
  protectedPaths?: readonly string[];
  /** Apply Windows rules. Defaults to the current platform. */
  windows?: boolean;
}

/**
 * Decides whether a command may run. Order of precedence:
 *   1. deny rules (built-in, global and per-folder) always win
 *   2. path arguments that leave the folder are refused
 *   3. allow rules from the configuration, then granted permissions
 *   4. anything else needs the user's permission (or is refused when
 *      permission requests are disabled for the folder)
 */
export function evaluate(input: EvaluateInput): Decision {
  const { folder, argv, cwd } = input;
  if (argv.length === 0) {
    return { kind: 'deny', reason: 'The command is empty.' };
  }
  const command = formatCommand(argv);
  const windows = input.windows ?? process.platform === 'win32';

  const globalHit = input.globalDeny.find((p) => matchPattern(p, argv, { windows }));
  if (globalHit) {
    return { kind: 'deny', reason: `"${command}" is blocked by the deny rule "${globalHit.source}".` };
  }
  const folderHit = folder.deny.find((p) => matchPattern(p, argv, { windows }));
  if (folderHit) {
    return {
      kind: 'deny',
      reason: `"${command}" is blocked in folder "${folder.name}" by the deny rule "${folderHit.source}".`,
    };
  }

  for (const protectedPath of input.protectedPaths ?? []) {
    if (isInside(protectedPath, cwd)) {
      return { kind: 'deny', reason: 'Commands cannot run inside the scoped-shell state directory.' };
    }
  }

  for (const protectedPath of input.protectedPaths ?? []) {
    const hits = findPathsInside(protectedPath, cwd, argv.slice(1));
    if (hits.length > 0) {
      return {
        kind: 'deny',
        reason: `Argument ${quoteList(hits.map((h) => h.argument))} refers to the scoped-shell state directory, which commands may not touch.`,
      };
    }
  }

  if (folder.restrictPathArguments && windows && isPowerShellCmdlet(argv[0] as string)) {
    const escapes = findPowerShellEscapes(argv.slice(1));
    if (escapes.length > 0) {
      return {
        kind: 'deny',
        reason: `Argument ${quoteList(escapes)} is a PowerShell provider path or home-relative path, which can point outside folder "${folder.name}".`,
      };
    }
  }

  const violations = findPathViolations(folder.root, cwd, argv.slice(1), windows);
  if (folder.restrictPathArguments && violations.length > 0) {
    const list = violations.map((v) => `"${v.argument}" (${v.resolved})`).join(', ');
    return {
      kind: 'deny',
      reason: `Argument ${list} points outside folder "${folder.name}" (${folder.root}). Only paths inside the folder are allowed.`,
    };
  }

  const configHit = folder.allow.find((p) => matchPattern(p, argv, { windows }));
  if (configHit) {
    return { kind: 'allow', source: 'config', pattern: configHit.source };
  }
  const grants = input.grants ?? { permanent: [], session: [], once: [] };
  for (const [source, patterns] of [
    ['grant', grants.permanent],
    ['session', grants.session],
    ['once', grants.once],
  ] as const) {
    const hit = patterns.find((pattern) => safeMatch(pattern, argv, windows));
    if (hit) {
      return { kind: 'allow', source, pattern: hit };
    }
  }

  if (!folder.allowPermissionRequests) {
    return {
      kind: 'deny',
      reason: `"${command}" is not on the allow list of folder "${folder.name}", and permission requests are disabled for it.`,
    };
  }
  return {
    kind: 'ask',
    reason: `"${command}" is not on the allow list of folder "${folder.name}".`,
  };
}

function safeMatch(pattern: string, argv: readonly string[], windows: boolean): boolean {
  try {
    return matchPattern(compilePattern(pattern, { windows }), argv, { windows });
  } catch {
    return false;
  }
}

function quoteList(values: readonly string[]): string {
  return values.map((v) => `"${v}"`).join(', ');
}
