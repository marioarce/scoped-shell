import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig, sampleConfig } from '../src/config.js';
import { makeConfig, tempDir } from './helpers.js';

describe('configuration', () => {
  it('applies defaults and per-folder overrides', () => {
    const a = tempDir();
    const b = tempDir();
    const config = makeConfig({
      defaults: { timeoutSeconds: 30, env: { CI: '1' } },
      folders: [
        { name: 'a', path: a, allow: ['ls *'] },
        { name: 'b', path: b, timeoutSeconds: 5, restrictPathArguments: false, env: { FOO: 'bar' } },
      ],
    });
    expect(config.folders[0]).toMatchObject({
      root: a,
      timeoutMs: 30_000,
      restrictPathArguments: true,
      env: { CI: '1' },
    });
    expect(config.folders[1]).toMatchObject({
      timeoutMs: 5_000,
      restrictPathArguments: false,
      env: { CI: '1', FOO: 'bar' },
    });
  });

  it('resolves relative folder paths against the configuration file', () => {
    const base = tempDir();
    const config = parseConfig(
      { auditLog: false, folders: [{ name: 'here', path: '.' }] },
      path.join(base, 'config.json'),
    );
    expect(config.folders[0]?.root).toBe(base);
  });

  it('always includes the built-in deny rules', () => {
    const config = makeConfig({ folders: [{ name: 'a', path: tempDir() }] });
    expect(config.globalDeny.map((p) => p.source)).toContain('sudo *');
  });

  it.each([
    ['no folders', { folders: [] }],
    ['unknown keys', { folders: [{ name: 'a', path: '.', allwo: [] }] }],
    ['bad folder names', { folders: [{ name: 'a b', path: '.' }] }],
    ['missing directories', { folders: [{ name: 'a', path: './does-not-exist' }] }],
    ['wildcard executables', { folders: [{ name: 'a', path: '.', allow: ['* build'] }] }],
    [
      'duplicate names',
      {
        folders: [
          { name: 'a', path: '.' },
          { name: 'a', path: '.' },
        ],
      },
    ],
  ])('rejects %s', (_label, raw) => {
    expect(() => parseConfig(raw, path.join(tempDir(), 'config.json'))).toThrow(ConfigError);
  });

  it('produces a valid sample', () => {
    const sample = sampleConfig();
    expect(sample.folders?.[0]?.allow?.length).toBeGreaterThan(0);
  });
});

describe('configuration errors', () => {
  it('explains settings placed at the top level', () => {
    expect(() =>
      parseConfig(
        { env: { PATH: '/bin' }, folders: [{ name: 'a', path: '.' }] },
        path.join(tempDir(), 'c.json'),
      ),
    ).toThrow(/"env" must go inside "defaults" or a folder/);
  });

  it('defaults to a filtered environment and merges passEnv', () => {
    const config = makeConfig({
      defaults: { passEnv: ['A'] },
      folders: [
        { name: 'a', path: tempDir() },
        { name: 'b', path: tempDir(), inheritEnv: 'all', passEnv: ['B', 'A'] },
      ],
    });
    expect(config.folders[0]).toMatchObject({ inheritEnv: 'safe', passEnv: ['A'] });
    expect(config.folders[1]).toMatchObject({ inheritEnv: 'all', passEnv: ['A', 'B'] });
  });
});
