import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluate } from '../src/policy.js';
import { makeConfig, tempDir } from './helpers.js';

function setup(overrides: Record<string, unknown> = {}) {
  const root = tempDir();
  const config = makeConfig({
    deny: ['shutdown *'],
    folders: [
      {
        name: 'app',
        path: root,
        allow: ['rm *', 'dotnet build *', 'git status'],
        deny: ['rm -rf *'],
        ...overrides,
      },
    ],
  });
  const folder = config.folders[0]!;
  const run = (argv: string[], extra: Partial<Parameters<typeof evaluate>[0]> = {}) =>
    evaluate({ folder, globalDeny: config.globalDeny, argv, cwd: root, ...extra });
  return { root, config, folder, run };
}

describe('evaluate', () => {
  it('allows commands on the allow list', () => {
    const { run } = setup();
    expect(run(['dotnet', 'build', '-c', 'Release'])).toMatchObject({ kind: 'allow', source: 'config' });
    expect(run(['rm', 'bin/file.dll'])).toMatchObject({ kind: 'allow', pattern: 'rm *' });
  });

  it('applies deny rules before allow rules', () => {
    const { run } = setup();
    expect(run(['rm', '-rf', 'bin'])).toMatchObject({ kind: 'deny' });
    expect(run(['shutdown', '-h', 'now'])).toMatchObject({ kind: 'deny' });
    expect(run(['sudo', 'rm', 'x'])).toMatchObject({ kind: 'deny' });
  });

  it('refuses path arguments outside the folder', () => {
    const { run } = setup();
    const decision = run(['rm', '../../etc/hosts']);
    expect(decision.kind).toBe('deny');
    expect(decision.kind === 'deny' && decision.reason).toMatch(/outside folder "app"/);
    expect(run(['rm', '/etc/hosts']).kind).toBe('deny');
  });

  it('can allow outside paths when restrictPathArguments is off', () => {
    const { run } = setup({ restrictPathArguments: false });
    expect(run(['rm', '/tmp/somewhere']).kind).toBe('allow');
  });

  it('asks for permission for commands that are not listed', () => {
    const { run } = setup();
    expect(run(['npm', 'install'])).toMatchObject({ kind: 'ask' });
  });

  it('denies unlisted commands when permission requests are disabled', () => {
    const { run } = setup({ allowPermissionRequests: false });
    expect(run(['npm', 'install'])).toMatchObject({ kind: 'deny' });
  });

  it('uses granted permissions', () => {
    const { run } = setup();
    const grants = { permanent: ['npm ci'], session: ['npm install *'], once: ['npm test'] };
    expect(run(['npm', 'ci'], { grants })).toMatchObject({ kind: 'allow', source: 'grant' });
    expect(run(['npm', 'install', 'zod'], { grants })).toMatchObject({ kind: 'allow', source: 'session' });
    expect(run(['npm', 'test'], { grants })).toMatchObject({ kind: 'allow', source: 'once' });
  });

  it('never lets grants override deny rules', () => {
    const { run } = setup();
    const grants = { permanent: ['rm -rf *'], session: [], once: [] };
    expect(run(['rm', '-rf', 'x'], { grants }).kind).toBe('deny');
  });

  it('protects the state directory', () => {
    const { root, run } = setup();
    const state = path.join(root, '.state');
    mkdirSync(state);
    expect(run(['rm', '.state/grants.json'], { protectedPaths: [state] }).kind).toBe('deny');
    expect(run(['git', 'status'], { cwd: state, protectedPaths: [state] }).kind).toBe('deny');
  });

  it('denies empty commands', () => {
    const { run } = setup();
    expect(run([]).kind).toBe('deny');
  });
});
