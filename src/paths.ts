import { realpathSync } from 'node:fs';
import path from 'node:path';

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
      entries.push({ argument: arg, resolved: resolveReal(cwd, candidate) });
    }
  }
  return entries;
}

function pathCandidates(arg: string, windows: boolean): string[] {
  if (arg === '' || arg === '-' || arg === '--') return [];
  if (arg.startsWith('-')) {
    const eq = arg.indexOf('=');
    return eq > 0 && eq < arg.length - 1 ? [arg.slice(eq + 1)] : [];
  }
  // Windows-style switches such as /s or /format:list are options, not paths.
  if (windows && /^\/[A-Za-z?][A-Za-z0-9-]*(:.*)?$/.test(arg)) return [];
  return [arg];
}

function isUrlLike(value: string): boolean {
  return /^[A-Za-z][A-Za-z0-9+.-]+:\/\//.test(value);
}
