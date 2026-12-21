import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findPathViolations, isInside, resolveReal } from '../src/paths.js';
import { tempDir } from './helpers.js';

describe('path containment', () => {
  it('detects paths inside and outside a root', () => {
    expect(isInside('/a/b', '/a/b', false)).toBe(true);
    expect(isInside('/a/b', '/a/b/c', false)).toBe(true);
    expect(isInside('/a/b', '/a/bc', false)).toBe(false);
    expect(isInside('/a/b', '/a', false)).toBe(false);
  });

  it('resolves paths that do not exist yet', () => {
    const root = tempDir();
    expect(resolveReal(root, 'new/file.txt')).toBe(path.join(root, 'new', 'file.txt'));
  });

  it('finds arguments that leave the folder', () => {
    const root = tempDir();
    mkdirSync(path.join(root, 'src'));
    const args = [
      '-rf',
      'src',
      '../outside',
      '/etc/passwd',
      'build',
      '--output=../x',
      'https://example.com/a',
    ];
    const found = findPathViolations(root, root, args, false).map((v) => v.argument);
    expect(found).toEqual(['../outside', '/etc/passwd', '--output=../x']);
  });

  it('follows symbolic links that point outside the folder', () => {
    const root = tempDir();
    const outside = tempDir();
    writeFileSync(path.join(outside, 'secret.txt'), 'secret');
    symlinkSync(outside, path.join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    const found = findPathViolations(root, root, ['link/secret.txt', 'link'], false);
    expect(found.map((v) => v.argument)).toEqual(['link/secret.txt', 'link']);
  });

  it('ignores Windows-style switches on Windows', () => {
    const root = tempDir();
    expect(findPathViolations(root, root, ['/s', '/format:list'], true)).toEqual([]);
  });

  it('checks values attached to short options and NAME=value arguments', () => {
    const root = tempDir();
    const args = ['-o/etc/x', '-C../other', '-Wall', '-O2', 'CONFIG=/etc/conf', 'MODE=fast', '-I./include'];
    const found = findPathViolations(root, root, args, false).map((v) => v.argument);
    expect(found).toEqual(['-o/etc/x', '-C../other', 'CONFIG=/etc/conf']);
  });

  it('checks file URLs but not web URLs', () => {
    const root = tempDir();
    const args = ['file:///etc/passwd', 'https://example.com/a', `file://${path.join(root, 'ok.txt')}`];
    const found = findPathViolations(root, root, args, false).map((v) => v.argument);
    expect(found).toEqual(['file:///etc/passwd']);
  });

  it('refuses file URLs that cannot be converted to a local path', () => {
    const root = tempDir();
    const args = ['file://server/etc/passwd', 'file://%zz/x', 'file://remote-host/share/file'];
    const found = findPathViolations(root, root, args, false).map((v) => v.argument);
    expect(found).toEqual(args);
  });
});
