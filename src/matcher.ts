import { tokenize } from './tokenize.js';

/**
 * Command patterns are written like command lines and matched token by token
 * against the argument vector of the requested command.
 *
 *  - `dotnet build *`   a trailing `*` token matches zero or more remaining arguments
 *  - `git status`       matches exactly `git status` and nothing else
 *  - `npm run ?*`       inside a token, `*` matches any characters and `?` matches one
 *  - `rm * -v`          a `*` token that is not last matches exactly one argument
 *  - `ls "*"`           a quoted `*` is a literal asterisk
 *
 * The executable (first token) must match exactly. On Windows the comparison is
 * case-insensitive and ignores a trailing .exe, .cmd, .bat or .com extension.
 */

export interface CompiledPattern {
  source: string;
  tokens: PatternToken[];
}

type PatternToken =
  { kind: 'rest' } | { kind: 'any' } | { kind: 'literal'; value: string } | { kind: 'glob'; regex: RegExp };

const WILDCARD_SENTINEL = '\u0000';

export interface MatchOptions {
  windows?: boolean;
}

export function compilePattern(source: string, options: MatchOptions = {}): CompiledPattern {
  const windows = options.windows ?? process.platform === 'win32';
  // Mark unquoted wildcards so that quoted ones can be treated as literals.
  const marked = markUnquotedWildcards(source);
  const raw = tokenize(marked, { posix: !windows });
  if (raw.length === 0) {
    throw new Error(`Empty command pattern: "${source}"`);
  }
  const tokens: PatternToken[] = raw.map((token, index) => {
    const isLast = index === raw.length - 1;
    if (token === `${WILDCARD_SENTINEL}*`) {
      return isLast && index > 0 ? { kind: 'rest' } : { kind: 'any' };
    }
    if (!token.includes(WILDCARD_SENTINEL)) {
      return { kind: 'literal', value: token };
    }
    return { kind: 'glob', regex: globToRegex(token, windows && index === 0) };
  });
  if (tokens[0]?.kind !== 'literal') {
    throw new Error(`The executable in a command pattern cannot be a wildcard: "${source}"`);
  }
  return { source, tokens };
}

export function matchPattern(
  pattern: CompiledPattern,
  argv: readonly string[],
  options: MatchOptions = {},
): boolean {
  const windows = options.windows ?? process.platform === 'win32';
  const { tokens } = pattern;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] as PatternToken;
    if (token.kind === 'rest') {
      return true;
    }
    const arg = argv[i];
    if (arg === undefined) {
      return false;
    }
    switch (token.kind) {
      case 'any':
        break;
      case 'literal':
        if (i === 0 ? !sameExecutable(token.value, arg, windows) : token.value !== arg) {
          return false;
        }
        break;
      case 'glob':
        if (!token.regex.test(arg)) {
          return false;
        }
        break;
    }
  }
  return argv.length === tokens.length;
}

function sameExecutable(expected: string, actual: string, windows: boolean): boolean {
  if (!windows) {
    return expected === actual;
  }
  const normalize = (value: string): string => value.toLowerCase().replace(/\.(exe|cmd|bat|com)$/, '');
  return normalize(expected) === normalize(actual);
}

function markUnquotedWildcards(source: string): string {
  let out = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i] as string;
    if (quote) {
      if (ch === quote) quote = null;
      out += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '*' || ch === '?') {
      out += WILDCARD_SENTINEL + ch;
      continue;
    }
    out += ch;
  }
  return out;
}

function globToRegex(token: string, caseInsensitive: boolean): RegExp {
  let regex = '^';
  for (let i = 0; i < token.length; i++) {
    const ch = token[i] as string;
    if (ch === WILDCARD_SENTINEL) {
      const wildcard = token[i + 1];
      regex += wildcard === '*' ? '.*' : '.';
      i++;
      continue;
    }
    regex += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  regex += '$';
  return new RegExp(regex, caseInsensitive ? 'si' : 's');
}
