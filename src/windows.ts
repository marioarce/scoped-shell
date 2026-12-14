/**
 * Windows-specific command handling.
 *
 * Commands normally run directly, without a shell. On Windows two kinds of
 * commands are not executables and need an interpreter:
 *
 *  - cmd.exe built-ins (`dir`, `type`, `copy`, ...). They run through
 *    `cmd.exe /d /v:off /s /c` with every argument checked and quoted so that
 *    nothing in it can be interpreted by cmd.
 *  - PowerShell cmdlets (`Get-ChildItem`, `Get-Content`, ...), recognised by
 *    their Verb-Noun name. They run through PowerShell with `-EncodedCommand`;
 *    every value is passed as a single-quoted literal, so it can never be
 *    evaluated as code.
 */

export class WindowsCommandError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WindowsCommandError';
  }
}

/** cmd.exe built-ins that can be run safely. `start`, `call`, `for` and `cmd` are left out on purpose. */
export const CMD_BUILTINS: ReadonlySet<string> = new Set([
  'copy',
  'del',
  'dir',
  'echo',
  'erase',
  'md',
  'mkdir',
  'mklink',
  'move',
  'rd',
  'ren',
  'rename',
  'rmdir',
  'type',
  'ver',
  'vol',
]);

export type PowerShellHost = 'powershell' | 'pwsh';

export interface Invocation {
  file: string;
  args: string[];
  /** Pass `args` to CreateProcess exactly as given (needed for cmd.exe quoting). */
  windowsVerbatimArguments?: boolean;
}

export function isCmdBuiltin(executable: string): boolean {
  return CMD_BUILTINS.has(executable.toLowerCase());
}

export function isPowerShellCmdlet(executable: string): boolean {
  return /^[A-Za-z]+-[A-Za-z][A-Za-z0-9]*$/.test(executable);
}

/** Builds the cmd.exe invocation for a built-in command. */
export function cmdInvocation(argv: readonly string[], comSpec = 'cmd.exe'): Invocation {
  const [builtin, ...args] = argv;
  if (!builtin || !isCmdBuiltin(builtin)) {
    throw new WindowsCommandError(`"${builtin}" is not a supported cmd.exe built-in.`);
  }
  const line = [builtin.toLowerCase(), ...args.map(quoteCmdArgument)].join(' ');
  return {
    file: comSpec,
    args: ['/d', '/v:off', '/s', '/c', `"${line}"`],
    windowsVerbatimArguments: true,
  };
}

function quoteCmdArgument(arg: string): string {
  if (/["%\r\n\0]/.test(arg)) {
    throw new WindowsCommandError(
      `Arguments of cmd.exe built-ins cannot contain double quotes, percent signs or line breaks: ${arg}`,
    );
  }
  // Inside double quotes, cmd.exe treats & | < > ^ ( ) and delimiters literally.
  return arg === '' || /[\s&|<>^(),;=!]/.test(arg) ? `"${arg}"` : arg;
}

/** Builds the PowerShell invocation for a cmdlet. */
export function powerShellInvocation(
  argv: readonly string[],
  host: PowerShellHost = 'powershell',
): Invocation {
  const [cmdlet, ...args] = argv;
  if (!cmdlet || !isPowerShellCmdlet(cmdlet)) {
    throw new WindowsCommandError(`"${cmdlet}" is not a PowerShell cmdlet name.`);
  }
  const parts = args.map((arg) =>
    /^-[A-Za-z][A-Za-z0-9]*:?$/.test(arg) ? arg : quotePowerShellLiteral(arg),
  );
  const script = [
    "$ProgressPreference = 'SilentlyContinue'",
    "if ($PSStyle) { $PSStyle.OutputRendering = 'PlainText' }",
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    "$ErrorActionPreference = 'Stop'",
    `try { & ${cmdlet}${parts.length ? ` ${parts.join(' ')}` : ''} } catch { [Console]::Error.WriteLine($_.ToString()); exit 1 }`,
  ].join('; ');
  return {
    file: host === 'pwsh' ? 'pwsh.exe' : 'powershell.exe',
    args: [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-OutputFormat',
      'Text',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
  };
}

/**
 * A single-quoted PowerShell string is never expanded. Single quotes, including
 * the typographic variants PowerShell also accepts, are escaped by doubling them.
 */
export function quotePowerShellLiteral(value: string): string {
  return `'${value.replace(/['‘’‚‛]/g, '$&$&')}'`;
}

/**
 * PowerShell resolves some arguments outside the file system or relative to the
 * home folder, even when quoted: provider paths (`HKLM:\`, `Env:`, `Cert:`) and `~`.
 * Returns the arguments that must be refused for a cmdlet.
 */
export function findPowerShellEscapes(args: readonly string[]): string[] {
  return args.filter((arg) => !arg.startsWith('-') && (/^~/.test(arg) || /^[A-Za-z][A-Za-z0-9]+:/.test(arg)));
}

/** Merges environment variables, treating names case-insensitively on Windows. */
export function mergeEnv(
  base: NodeJS.ProcessEnv,
  extra: Record<string, string>,
  windows = process.platform === 'win32',
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    if (windows) {
      for (const existing of Object.keys(merged)) {
        if (existing.toLowerCase() === key.toLowerCase()) delete merged[existing];
      }
    }
    merged[key] = value;
  }
  return merged;
}
