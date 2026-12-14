import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluate } from '../src/policy.js';
import { runCommand } from '../src/runner.js';
import {
  cmdInvocation,
  findPowerShellEscapes,
  isCmdBuiltin,
  isPowerShellCmdlet,
  mergeEnv,
  powerShellInvocation,
  quotePowerShellLiteral,
  WindowsCommandError,
} from '../src/windows.js';
import { makeConfig, tempDir } from './helpers.js';

const decodeScript = (args: readonly string[]): string =>
  Buffer.from(args[args.length - 1] as string, 'base64').toString('utf16le');

describe('cmd.exe built-ins', () => {
  it('recognises supported built-ins case-insensitively', () => {
    expect(isCmdBuiltin('dir')).toBe(true);
    expect(isCmdBuiltin('DIR')).toBe(true);
    expect(isCmdBuiltin('start')).toBe(false);
    expect(isCmdBuiltin('cmd')).toBe(false);
  });

  it('quotes arguments so cmd.exe treats them literally', () => {
    const invocation = cmdInvocation(['dir', '/b', 'My Folder', 'a&b', 'x|y', '(1).txt'], 'cmd.exe');
    expect(invocation.file).toBe('cmd.exe');
    expect(invocation.windowsVerbatimArguments).toBe(true);
    expect(invocation.args).toEqual([
      '/d',
      '/v:off',
      '/s',
      '/c',
      '"dir /b "My Folder" "a&b" "x|y" "(1).txt""',
    ]);
  });

  it.each(['50%', '%PATH%', 'say "hi"', 'a\nb'])('refuses arguments cmd.exe could expand: %j', (arg) => {
    expect(() => cmdInvocation(['echo', arg])).toThrow(WindowsCommandError);
  });

  it('refuses commands that are not built-ins', () => {
    expect(() => cmdInvocation(['start', 'x'])).toThrow(WindowsCommandError);
  });
});

describe('PowerShell cmdlets', () => {
  it('recognises Verb-Noun names', () => {
    expect(isPowerShellCmdlet('Get-ChildItem')).toBe(true);
    expect(isPowerShellCmdlet('get-content')).toBe(true);
    expect(isPowerShellCmdlet('git')).toBe(false);
    expect(isPowerShellCmdlet('my-tool.exe')).toBe(false);
    expect(isPowerShellCmdlet('./Get-Thing')).toBe(false);
  });

  it('passes values as single-quoted literals and parameters as names', () => {
    const invocation = powerShellInvocation(['Get-Content', '-Path', "it's.txt", '-TotalCount', '5'], 'pwsh');
    expect(invocation.file).toBe('pwsh.exe');
    expect(invocation.args).toContain('-EncodedCommand');
    expect(decodeScript(invocation.args)).toContain("& Get-Content -Path 'it''s.txt' -TotalCount '5'");
  });

  it('escapes typographic quotes, which PowerShell also treats as quotes', () => {
    expect(quotePowerShellLiteral('a\u2019b')).toBe("'a\u2019\u2019b'");
  });

  it('uses Windows PowerShell by default', () => {
    expect(powerShellInvocation(['Get-Date']).file).toBe('powershell.exe');
  });

  it('finds provider and home-relative paths', () => {
    expect(
      findPowerShellEscapes(['HKLM:\\Software', 'Env:', '~\\.ssh', 'file.txt', '-Path', 'C:\\x']),
    ).toEqual(['HKLM:\\Software', 'Env:', '~\\.ssh']);
  });

  const pwsh = ['pwsh', '/opt/pwsh/pwsh'].find((candidate) => !spawnSync(candidate, ['-v']).error);

  it.runIf(pwsh)('runs cmdlets without evaluating their arguments', () => {
    const cwd = tempDir();
    writeFileSync(path.join(cwd, 'a.txt'), 'hello');
    const run = (argv: string[]) =>
      spawnSync(pwsh as string, powerShellInvocation(argv, 'pwsh').args, { cwd, encoding: 'utf8' });

    expect(run(['Get-Content', 'a.txt']).stdout.trim()).toBe('hello');
    const injected = run(['Write-Output', "x'; Write-Output INJECTED #", '$(Get-Date)']);
    expect(injected.stdout.replace(/\r\n/g, '\n')).toBe("x'; Write-Output INJECTED #\n$(Get-Date)\n");
    const failed = run(['Get-Content', 'missing.txt']);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toMatch(/missing\.txt/);
  });
});

describe('Windows policy rules', () => {
  const setup = () => {
    const root = tempDir();
    const config = makeConfig({
      folders: [{ name: 'app', path: root, allow: ['Get-ChildItem *', 'Get-Content *', 'dotnet build *'] }],
    });
    const folder = config.folders[0]!;
    return (argv: string[]) =>
      evaluate({ folder, globalDeny: config.globalDeny, argv, cwd: root, windows: true });
  };

  it('matches executables case-insensitively and without extension', () => {
    const run = setup();
    expect(run(['DotNet.exe', 'build']).kind).toBe('allow');
    expect(run(['get-childitem', '-Name']).kind).toBe('allow');
  });

  it('refuses provider paths and ~ for cmdlets', () => {
    const run = setup();
    expect(run(['Get-ChildItem', 'HKLM:\\Software']).kind).toBe('deny');
    expect(run(['Get-Content', '~\\secrets.txt']).kind).toBe('deny');
    expect(run(['Get-Content', 'Env:PATH']).kind).toBe('deny');
  });

  it('blocks cmdlets that run arbitrary code', () => {
    const run = setup();
    expect(run(['Invoke-Expression', 'Get-Date']).kind).toBe('deny');
    expect(run(['start-process', 'notepad']).kind).toBe('deny');
  });
});

describe('mergeEnv', () => {
  it('replaces variables case-insensitively on Windows', () => {
    expect(mergeEnv({ Path: 'a', HOME: 'h' }, { PATH: 'b' }, true)).toEqual({ PATH: 'b', HOME: 'h' });
  });

  it('keeps case-sensitive names elsewhere', () => {
    expect(mergeEnv({ Path: 'a' }, { PATH: 'b' }, false)).toEqual({ Path: 'a', PATH: 'b' });
  });
});

describe.runIf(process.platform === 'win32')('running on Windows', () => {
  const base = { env: process.env, timeoutMs: 30_000, maxOutputBytes: 1024 * 1024 };

  it('runs cmd.exe built-ins', async () => {
    const cwd = tempDir();
    writeFileSync(path.join(cwd, 'a b.txt'), 'hello');
    const listed = await runCommand({ ...base, cwd, argv: ['dir', '/b'] });
    expect(listed.exitCode).toBe(0);
    expect(listed.stdout).toContain('a b.txt');
    const typed = await runCommand({ ...base, cwd, argv: ['type', 'a b.txt'] });
    expect(typed.stdout.trim()).toBe('hello');
  });

  it('keeps cmd.exe operators inside arguments literal', async () => {
    const result = await runCommand({ ...base, cwd: tempDir(), argv: ['echo', 'a&echo', 'INJECTED'] });
    expect(result.stdout).toContain('"a&echo"');
  });

  it('runs PowerShell cmdlets', async () => {
    const cwd = tempDir();
    writeFileSync(path.join(cwd, 'a.txt'), 'hello');
    const result = await runCommand({ ...base, cwd, argv: ['Get-Content', 'a.txt'] });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('hello');
  });

  it('runs .cmd shims such as npm', async () => {
    const result = await runCommand({ ...base, cwd: tempDir(), argv: ['npm', '--version'] });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
  });
});
