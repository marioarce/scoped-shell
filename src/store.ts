import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type GrantScope = 'once' | 'session' | 'always';
export type RequestStatus = 'pending' | 'approved' | 'denied';

export interface PermanentGrant {
  folder: string;
  root: string;
  pattern: string;
  grantedAt: string;
  reason?: string;
}

export interface PermissionRequest {
  id: string;
  folder: string;
  root: string;
  command: string;
  pattern: string;
  cwd: string;
  reason?: string;
  createdAt: string;
  status: RequestStatus;
  scope?: GrantScope;
  decidedAt?: string;
  /** Set by the server once it has picked up the decision. */
  appliedAt?: string;
  /** Identifies the server process that created the request. */
  serverId: string;
}

/**
 * File-backed storage for permanent grants and pending permission requests.
 * Files are written atomically (write to a temporary file, then rename) so
 * that the server and the command line can share them safely.
 */
export class Store {
  readonly grantsFile: string;
  readonly requestsDir: string;

  constructor(readonly dir: string) {
    this.grantsFile = path.join(dir, 'grants.json');
    this.requestsDir = path.join(dir, 'requests');
  }

  listGrants(): PermanentGrant[] {
    if (!existsSync(this.grantsFile)) return [];
    const data = JSON.parse(readFileSync(this.grantsFile, 'utf8')) as { grants?: PermanentGrant[] };
    return Array.isArray(data.grants) ? data.grants : [];
  }

  addGrant(grant: Omit<PermanentGrant, 'grantedAt'>): PermanentGrant {
    const grants = this.listGrants();
    const existing = grants.find((g) => g.root === grant.root && g.pattern === grant.pattern);
    if (existing) return existing;
    const created: PermanentGrant = { ...grant, grantedAt: new Date().toISOString() };
    grants.push(created);
    this.writeJson(this.grantsFile, { grants });
    return created;
  }

  removeGrant(folder: string, pattern: string): boolean {
    const grants = this.listGrants();
    const kept = grants.filter((g) => !(g.folder === folder && g.pattern === pattern));
    if (kept.length === grants.length) return false;
    this.writeJson(this.grantsFile, { grants: kept });
    return true;
  }

  createRequest(request: Omit<PermissionRequest, 'id' | 'createdAt' | 'status'>): PermissionRequest {
    const created: PermissionRequest = {
      ...request,
      id: randomBytes(4).toString('hex'),
      createdAt: new Date().toISOString(),
      status: 'pending',
    };
    this.writeJson(this.requestPath(created.id), created);
    return created;
  }

  getRequest(id: string): PermissionRequest | undefined {
    if (!/^[a-f0-9]{8}$/.test(id)) return undefined;
    const file = this.requestPath(id);
    if (!existsSync(file)) return undefined;
    return JSON.parse(readFileSync(file, 'utf8')) as PermissionRequest;
  }

  listRequests(status?: RequestStatus): PermissionRequest[] {
    if (!existsSync(this.requestsDir)) return [];
    return readdirSync(this.requestsDir)
      .filter((name) => /^[a-f0-9]{8}\.json$/.test(name))
      .map((name) => this.getRequest(name.slice(0, 8)))
      .filter((r): r is PermissionRequest => r !== undefined && (!status || r.status === status))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  updateRequest(request: PermissionRequest): void {
    this.writeJson(this.requestPath(request.id), request);
  }

  private requestPath(id: string): string {
    return path.join(this.requestsDir, `${id}.json`);
  }

  private writeJson(file: string, value: unknown): void {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  }
}
