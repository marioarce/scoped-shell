import { describe, expect, it } from 'vitest';
import { buildEnv } from '../src/env.js';

const parent = {
  PATH: '/usr/bin',
  HOME: '/home/me',
  LC_ALL: 'C',
  SSH_AUTH_SOCK: '/tmp/agent',
  GITHUB_TOKEN: 'secret',
  NPM_TOKEN: 'secret2',
  CUSTOM: 'keep',
};

describe('buildEnv', () => {
  it('passes only safe variables by default', () => {
    const env = buildEnv(parent, { inherit: 'safe', pass: [], extra: {} }, false);
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/home/me', LC_ALL: 'C' });
    expect(env.SSH_AUTH_SOCK).toBeUndefined();
  });

  it('passes extra named variables and lets configured values win', () => {
    const env = buildEnv(parent, { inherit: 'safe', pass: ['CUSTOM'], extra: { PATH: '/opt/bin' } }, false);
    expect(env).toMatchObject({ CUSTOM: 'keep', PATH: '/opt/bin' });
    expect(env.GITHUB_TOKEN).toBeUndefined();
  });

  it('passes the SSH agent only when it is named in passEnv', () => {
    const env = buildEnv(parent, { inherit: 'safe', pass: ['SSH_AUTH_SOCK'], extra: {} }, false);
    expect(env.SSH_AUTH_SOCK).toBe('/tmp/agent');
  });

  it('passes everything with inherit all', () => {
    const env = buildEnv(parent, { inherit: 'all', pass: [], extra: { A: '1' } }, false);
    expect(env).toEqual({ ...parent, A: '1' });
  });

  it('matches names case-insensitively on Windows', () => {
    const env = buildEnv(
      { Path: 'C:\\bin', SystemRoot: 'C:\\Windows', GITHUB_TOKEN: 'x', mine: 'y' },
      { inherit: 'safe', pass: ['MINE'], extra: {} },
      true,
    );
    expect(env).toEqual({ Path: 'C:\\bin', SystemRoot: 'C:\\Windows', mine: 'y' });
  });
});
