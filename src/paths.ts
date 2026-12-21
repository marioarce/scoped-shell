import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Resolves `target` against `base` and follows symbolic links for the part of
 * the path that exists, so that a link inside a folder that points outside of
 * it is detected. Parts of the path that do not exist yet are appended as-is.
 */
export function resolveReal(base: string, target: string): string {
  const absolute = path.resolve(base, target);
  const missing: string[] = [];
  let current = absolute;
  for (;;) {
    try {
      const real = realpathSync.native(current);
      return missing.length ? path.join(real, ...missing.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return absolute;
      }
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

/** True when `candidate` is `root` or a descendant of it. Both must be absolute and resolved. */
export function isInside(root: string, candidate: string, windows = process.platform === 'win32'): boolean {
  const normalize = (value: string): string => (windows ? value.toLowerCase() : value);
  const relative = path.relative(normalize(root), normalize(candidate));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export interface PathViolation {
  argument: string;
  resolved: string;
}

/**
 * Finds arguments that refer to a location outside `root`. Every non-option
 * argument is treated as a potential path, as is the value of `--option=value`
 * arguments. Arguments that do not exist and stay inside the folder (such as
 * `build` in `dotnet build`) are harmless and pass.
 */
export function findPathViolations(
  root: string,
  cwd: string,
  args: readonly string[],
  windows = process.platform === 'win32',
): PathViolation[] {
  return resolveArgumentPaths(cwd, args, windows).filter((entry) => !isInside(root, entry.resolved, windows));
}

/** Finds arguments that refer to `target` or anything below it. */
export function findPathsInside(
  target: string,
  cwd: string,
  args: readonly string[],
  windows = process.platform === 'win32',
): PathViolation[] {
  return resolveArgumentPaths(cwd, args, windows).filter((entry) =>
    isInside(target, entry.resolved, windows),
  );
}

/** Resolves every argument that could be a path (one entry per candidate). */
export function resolveArgumentPaths(
  cwd: string,
  args: readonly string[],
  windows = process.platform === 'win32',
): PathViolation[] {
  const entries: PathViolation[] = [];
  for (const arg of args) {
    for (const candidate of pathCandidates(arg, windows)) {
      if (isUrlLike(candidate)) continue;
      const local = fileUrlToPath(candidate);
      // A file URL that cannot be turned into a local path (for example one with a host name) is
      // treated as pointing at the top of the file system, so it is refused like any outside path.
      const resolved = local === null ? path.parse(path.resolve(cwd)).root : resolveReal(cwd, local);
      entries.push({ argument: arg, resolved });
    }
  }
  return entries;
}

function pathCandidates(arg: string, windows: boolean): string[] {
  if (arg === '' || arg === '-' || arg === '--') return [];
  if (arg.startsWith('-')) {
    const candidates: string[] = [];
    const eq = arg.indexOf('=');
    if (eq > 0 && eq < arg.length - 1) {
      candidates.push(arg.slice(eq + 1));
    } else if (/^-[A-Za-z]/.test(arg) && !arg.startsWith('--')) {
      // A value attached to a short option, such as -o/etc/x or -C../other.
      const attached = arg.slice(2);
      if (looksLikePath(attached, windows)) candidates.push(attached);
    }
    return candidates;
  }
  // Windows-style switches such as /s or /format:list are options, not paths.
  if (windows && /^\/[A-Za-z?][A-Za-z0-9-]*(:.*)?$/.test(arg)) return [];
  // NAME=value assignments, such as CONFIG=/etc/x, carry a path in the value.
  const assignment = /^[A-Za-z_][A-Za-z0-9_.-]*=(.+)$/.exec(arg);
  if (assignment && looksLikePath(assignment[1] as string, windows)) {
    return [arg, assignment[1] as string];
  }
  return [arg];
}

/** True for values that clearly name a location: absolute, home-relative or parent-relative. */
function looksLikePath(value: string, windows: boolean): boolean {
  if (value.startsWith('/') || value.startsWith('~') || value.startsWith('..')) return true;
  return windows && (value.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(value));
}

/** URLs such as https://host/x are not local paths; file:// URLs are, so they are checked. */
function isUrlLike(value: string): boolean {
  return /^[A-Za-z][A-Za-z0-9+.-]+:\/\//.test(value) && !/^file:\/\//i.test(value);
}

/**
 * Turns file:///path into /path so that it can be checked like any other path.
 * Returns null for a file URL that cannot be converted safely.
 */
function fileUrlToPath(value: string): string | null {
  if (!/^file:\/\//i.test(value)) return value;
  try {
    return fileURLToPath(value);
  } catch {
    return null;
  }
}
