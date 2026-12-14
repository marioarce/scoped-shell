import { describe, expect, it } from 'vitest';
import { compilePattern, matchPattern } from '../src/matcher.js';

const matches = (pattern: string, argv: string[], windows = false): boolean =>
  matchPattern(compilePattern(pattern, { windows }), argv, { windows });

describe('command patterns', () => {
  it('matches exact commands only', () => {
    expect(matches('git status', ['git', 'status'])).toBe(true);
    expect(matches('git status', ['git', 'status', '--short'])).toBe(false);
    expect(matches('git status', ['git'])).toBe(false);
  });

  it('treats a trailing * as any remaining arguments', () => {
    expect(matches('dotnet build *', ['dotnet', 'build'])).toBe(true);
    expect(matches('dotnet build *', ['dotnet', 'build', '-c', 'Release'])).toBe(true);
    expect(matches('dotnet build *', ['dotnet', 'test'])).toBe(false);
    expect(matches('rm *', ['rm', '-rf', 'bin'])).toBe(true);
  });

  it('treats a * token in the middle as exactly one argument', () => {
    expect(matches('git * --help', ['git', 'log', '--help'])).toBe(true);
    expect(matches('git * --help', ['git', '--help'])).toBe(false);
    expect(matches('git * --help', ['git', 'log', 'x', '--help'])).toBe(false);
  });

  it('supports wildcards inside a token', () => {
    expect(matches('npm run test:*', ['npm', 'run', 'test:unit'])).toBe(true);
    expect(matches('npm run test:*', ['npm', 'run', 'build'])).toBe(false);
    expect(matches('ls *.md', ['ls', 'README.md'])).toBe(true);
    expect(matches('ls file?.txt', ['ls', 'file1.txt'])).toBe(true);
    expect(matches('ls file?.txt', ['ls', 'file10.txt'])).toBe(false);
  });

  it('treats quoted wildcards literally', () => {
    expect(matches('echo "*"', ['echo', '*'])).toBe(true);
    expect(matches('echo "*"', ['echo', 'anything'])).toBe(false);
    expect(matches("ls 'a*'", ['ls', 'abc'])).toBe(false);
  });

  it('escapes regular expression characters', () => {
    expect(matches('echo a.b', ['echo', 'aXb'])).toBe(false);
    expect(matches('echo (x)*', ['echo', '(x)yz'])).toBe(true);
  });

  it('requires the executable to match exactly', () => {
    expect(matches('dotnet *', ['/usr/local/bin/dotnet', 'build'])).toBe(false);
    expect(matches('dotnet *', ['./dotnet', 'build'])).toBe(false);
    expect(matches('dotnet *', ['Dotnet', 'build'])).toBe(false);
  });

  it('compares the executable case-insensitively without extension on Windows', () => {
    expect(matches('dotnet *', ['DotNet.exe', 'build'], true)).toBe(true);
    expect(matches('npm test', ['npm.cmd', 'test'], true)).toBe(true);
    expect(matches('npm test', ['npm', 'TEST'], true)).toBe(false);
  });

  it('rejects patterns whose executable is a wildcard', () => {
    expect(() => compilePattern('*')).toThrow();
    expect(() => compilePattern('* build')).toThrow();
    expect(() => compilePattern('')).toThrow();
  });
});
