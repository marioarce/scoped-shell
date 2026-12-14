/**
 * Splits a command line into an argument vector without invoking a shell.
 *
 * Supported syntax:
 *  - whitespace separates arguments
 *  - 'single quotes' keep their content literally
 *  - "double quotes" keep their content, with \" and \\ escapes (POSIX mode)
 *  - a backslash escapes the next character outside quotes (POSIX mode only;
 *    on Windows a backslash is a path separator and is kept literally)
 *
 * Shell operators (pipes, redirections, command chaining, command
 * substitution and background jobs) are rejected when they appear unquoted,
 * because commands are never run through a shell and those operators would
 * otherwise be passed through as confusing literal arguments.
 */

export class TokenizeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TokenizeError';
  }
}

export interface TokenizeOptions {
  /** Use POSIX backslash escaping. Defaults to true on every platform except Windows. */
  posix?: boolean;
}

const FORBIDDEN_UNQUOTED: Record<string, string> = {
  ';': 'command chaining (;)',
  '&': 'command chaining or background jobs (&)',
  '|': 'pipes (|)',
  '<': 'input redirection (<)',
  '>': 'output redirection (>)',
  '`': 'command substitution (`)',
  '\n': 'multiple lines',
  '\r': 'multiple lines',
};

export function tokenize(input: string, options: TokenizeOptions = {}): string[] {
  const posix = options.posix ?? process.platform !== 'win32';
  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i] as string;

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (posix && ch === '\\' && (input[i + 1] === '"' || input[i + 1] === '\\')) {
        current += input[i + 1];
        i++;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }

    if (posix && ch === '\\') {
      const next = input[i + 1];
      if (next === undefined) {
        throw new TokenizeError('Command ends with an unfinished escape (\\).');
      }
      current += next;
      inToken = true;
      i++;
      continue;
    }

    if (ch === ' ' || ch === '\t') {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      continue;
    }

    const forbidden = FORBIDDEN_UNQUOTED[ch];
    if (forbidden) {
      throw new TokenizeError(
        `Shell operators are not supported: found ${forbidden}. ` +
          'Commands run without a shell; run each command separately, or quote the character if it is a literal argument.',
      );
    }
    if (ch === '$' && (input[i + 1] === '(' || input[i + 1] === '{')) {
      throw new TokenizeError('Shell expansion ($( or ${) is not supported. Commands run without a shell.');
    }

    current += ch;
    inToken = true;
  }

  if (quote) {
    throw new TokenizeError(`Command has an unterminated ${quote === '"' ? 'double' : 'single'} quote.`);
  }
  if (inToken) {
    tokens.push(current);
  }
  return tokens;
}

/**
 * Joins an argument vector back into a command line that `tokenize` turns into
 * the same arguments, with wildcards quoted so that the result can also be used
 * as an exact command pattern.
 */
export function formatCommand(argv: readonly string[], options: TokenizeOptions = {}): string {
  const posix = options.posix ?? process.platform !== 'win32';
  return argv.map((arg) => quoteArgument(arg, posix)).join(' ');
}

function quoteArgument(arg: string, posix: boolean): string {
  if (arg === '') return "''";
  if ((posix ? /^[A-Za-z0-9_@%+=:,./-]+$/ : /^[A-Za-z0-9_@%+=:,./\\-]+$/).test(arg)) return arg;
  if (!arg.includes("'")) return `'${arg}'`;
  if (!arg.includes('"') && !arg.includes('\\')) return `"${arg}"`;
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}
