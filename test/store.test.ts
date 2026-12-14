import { describe, expect, it } from 'vitest';
import { Store } from '../src/store.js';
import { tempDir } from './helpers.js';

describe('Store', () => {
  it('adds, de-duplicates and removes permanent grants', () => {
    const store = new Store(tempDir());
    store.addGrant({ folder: 'app', root: '/x', pattern: 'npm ci' });
    store.addGrant({ folder: 'app', root: '/x', pattern: 'npm ci' });
    expect(store.listGrants()).toHaveLength(1);
    expect(store.removeGrant('app', 'npm ci')).toBe(true);
    expect(store.removeGrant('app', 'npm ci')).toBe(false);
    expect(store.listGrants()).toEqual([]);
  });

  it('creates, lists and updates permission requests', () => {
    const store = new Store(tempDir());
    const request = store.createRequest({
      folder: 'app',
      root: '/x',
      command: 'npm install',
      pattern: 'npm install *',
      cwd: '/x',
      serverId: 'abc',
    });
    expect(request.id).toMatch(/^[a-f0-9]{8}$/);
    expect(store.listRequests('pending').map((r) => r.id)).toEqual([request.id]);
    store.updateRequest({ ...request, status: 'approved', scope: 'session' });
    expect(store.listRequests('pending')).toEqual([]);
    expect(store.getRequest(request.id)?.status).toBe('approved');
  });

  it('ignores ids that are not request ids', () => {
    const store = new Store(tempDir());
    expect(store.getRequest('../../etc/passwd')).toBeUndefined();
  });
});
