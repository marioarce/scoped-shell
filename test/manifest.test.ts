import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (file: string) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));

describe('registry manifest', () => {
  const pkg = read('package.json');
  const manifest = read('server.json');

  it('matches package.json', () => {
    expect(manifest.name).toBe(pkg.mcpName);
    expect(manifest.version).toBe(pkg.version);
    expect(manifest.packages).toHaveLength(1);
    expect(manifest.packages[0]).toMatchObject({
      registryType: 'npm',
      identifier: pkg.name,
      version: pkg.version,
      transport: { type: 'stdio' },
    });
  });

  it('uses a name the GitHub-based registry login accepts', () => {
    expect(pkg.mcpName).toMatch(/^io\.github\.marioarce\//);
  });
});
