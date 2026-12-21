import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { AuditLog } from './audit.js';
import { loadConfig, stateDir, type FolderPolicy, type LoadedConfig } from './config.js';
import { compilePattern, matchPattern } from './matcher.js';
import { isInside, resolveReal } from './paths.js';
import { evaluate, type Decision } from './policy.js';
import { buildEnv } from './env.js';
import { runCommand, type RunResult } from './runner.js';
import { Store, type GrantScope, type PermissionRequest } from './store.js';
import { formatCommand, tokenize, TokenizeError } from './tokenize.js';

export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UserError';
  }
}

export interface PreparedCommand {
  folder: FolderPolicy;
  argv: string[];
  command: string;
  cwd: string;
  decision: Decision;
}

export type PromptAnswer = GrantScope | 'deny' | 'cancel';

export interface PermissionPrompt {
  folder: FolderPolicy;
  command: string;
  pattern: string;
  cwd: string;
  reason?: string;
}

/** Asks the user directly. Returns `null` when the client cannot show prompts. */
export type Prompter = (prompt: PermissionPrompt) => Promise<PromptAnswer | null>;

export interface ShellOptions {
  configPath?: string;
  /** Use a fixed configuration instead of loading (and reloading) a file. */
  config?: LoadedConfig;
  stateDir?: string;
}

export type PermissionOutcome =
  | { status: 'approved'; scope: GrantScope; pattern: string }
  | { status: 'denied' }
  | { status: 'cancelled' }
  | { status: 'pending'; request: PermissionRequest };

/**
 * The policy engine behind the MCP tools: resolves folders, evaluates
 * commands, keeps session and one-time grants, and runs allowed commands.
 */
export class ScopedShell {
  readonly serverId = randomBytes(6).toString('hex');
  readonly store: Store;
  private readonly stateDir: string;
  private config: LoadedConfig;
  private configMtime = 0;
  private readonly configPath?: string;
  private readonly fixedConfig: boolean;
  private audit: AuditLog;
  private client?: string;
  private readonly sessionGrants = new Map<string, Set<string>>();
  private readonly onceGrants = new Map<string, string[]>();

  constructor(options: ShellOptions = {}) {
    this.stateDir = options.stateDir ?? stateDir();
    this.store = new Store(this.stateDir);
    this.fixedConfig = options.config !== undefined;
    this.configPath = options.configPath;
    if (options.config) {
      this.config = options.config;
    } else {
      this.config = loadConfig(this.configPath);
      this.configMtime = this.currentMtime();
    }
    this.audit = new AuditLog(this.config.auditLog, { client: () => this.client });
  }

  /** Records which MCP client is connected, so audit entries can name it. */
  setClient(name: string): void {
    this.client = name;
  }

  /** Returns the current configuration, reloading it when the file changed. */
  getConfig(): LoadedConfig {
    if (!this.fixedConfig) {
      const mtime = this.currentMtime();
      if (mtime !== this.configMtime) {
        try {
          this.config = loadConfig(this.config.sourcePath);
          this.audit = new AuditLog(this.config.auditLog, { client: () => this.client });
          this.configMtime = mtime;
        } catch (error) {
          process.stderr.write(
            `scoped-shell: keeping the previous configuration: ${(error as Error).message}\n`,
          );
        }
      }
    }
    return this.config;
  }

  getFolder(nameOrPath: string): FolderPolicy {
    const { folders } = this.getConfig();
    const byName = folders.find((f) => f.name === nameOrPath);
    if (byName) return byName;
    const resolved = resolveReal(process.cwd(), nameOrPath);
    const byPath = folders.find((f) => f.root === resolved);
    if (byPath) return byPath;
    const names = folders.map((f) => f.name).join(', ');
    throw new UserError(`Unknown folder "${nameOrPath}". Configured folders: ${names}.`);
  }

  listGrants(folder: FolderPolicy): { permanent: string[]; session: string[]; once: string[] } {
    this.syncRequests();
    return {
      permanent: this.store
        .listGrants()
        .filter((g) => g.root === folder.root)
        .map((g) => g.pattern),
      session: [...(this.sessionGrants.get(folder.root) ?? [])],
      once: [...(this.onceGrants.get(folder.root) ?? [])],
    };
  }

  prepare(folderName: string, commandLine: string, subdirectory?: string): PreparedCommand {
    const folder = this.getFolder(folderName);
    let argv: string[];
    try {
      argv = tokenize(commandLine);
    } catch (error) {
      if (error instanceof TokenizeError) throw new UserError(error.message);
      throw error;
    }
    const cwd = this.resolveCwd(folder, subdirectory);
    const decision = evaluate({
      folder,
      globalDeny: this.getConfig().globalDeny,
      argv,
      cwd,
      grants: this.listGrants(folder),
      protectedPaths: [resolveReal(process.cwd(), this.stateDir)],
    });
    return { folder, argv, command: formatCommand(argv), cwd, decision };
  }

  async run(
    prepared: PreparedCommand,
    options: { timeoutSeconds?: number; signal?: AbortSignal } = {},
  ): Promise<RunResult> {
    const { folder, argv, cwd, decision } = prepared;
    if (decision.kind !== 'allow') {
      throw new Error('Only allowed commands can be run.');
    }
    if (decision.source === 'once') {
      this.consumeOnce(folder.root, decision.pattern);
    }
    const timeoutMs = Math.min(
      folder.timeoutMs,
      options.timeoutSeconds ? options.timeoutSeconds * 1000 : folder.timeoutMs,
    );
    const result = await runCommand({
      argv,
      cwd,
      env: buildEnv(process.env, { inherit: folder.inheritEnv, pass: folder.passEnv, extra: folder.env }),
      powershell: folder.powershell,
      timeoutMs,
      maxOutputBytes: folder.maxOutputBytes,
      signal: options.signal,
    });
    this.audit.write({
      type: 'run',
      folder: folder.name,
      cwd,
      argv,
      decision: decision.source,
      pattern: decision.pattern,
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
      error: result.spawnError,
    });
    return result;
  }

  recordDenied(prepared: PreparedCommand, reason: string): void {
    this.audit.write({
      type: 'deny',
      folder: prepared.folder.name,
      cwd: prepared.cwd,
      command: prepared.command,
      reason,
    });
  }

  /**
   * Validates a proposed grant pattern. When none is given, the exact command
   * is used. A pattern must match the command it is requested for.
   */
  resolveGrantPattern(prepared: PreparedCommand, pattern?: string): string {
    if (!pattern || pattern.trim() === '') return prepared.command;
    let compiled;
    try {
      compiled = compilePattern(pattern.trim());
    } catch (error) {
      throw new UserError(`Invalid pattern: ${(error as Error).message}`);
    }
    if (!matchPattern(compiled, prepared.argv)) {
      throw new UserError(
        `The pattern "${pattern}" does not match the command "${prepared.command}". Propose a pattern that covers the command.`,
      );
    }
    return compiled.source;
  }

  /**
   * Asks for permission to run a command that is not allowed yet. Uses the
   * client's prompt when it has one, otherwise files a request the user can
   * approve from a terminal with `scoped-shell-mcp approve <id>`.
   */
  async requestPermission(
    prepared: PreparedCommand,
    options: { pattern?: string; reason?: string; prompter?: Prompter },
  ): Promise<PermissionOutcome> {
    const { folder } = prepared;
    if (prepared.decision.kind === 'deny') {
      throw new UserError(
        `${prepared.decision.reason} Deny rules cannot be overridden by a permission request.`,
      );
    }
    if (prepared.decision.kind === 'allow') {
      return { status: 'approved', scope: 'always', pattern: prepared.decision.pattern };
    }
    const pattern = this.resolveGrantPattern(prepared, options.pattern);

    const answer = options.prompter
      ? await options.prompter({
          folder,
          command: prepared.command,
          pattern,
          cwd: prepared.cwd,
          reason: options.reason,
        })
      : null;

    if (answer === null) {
      const request = this.store.createRequest({
        folder: folder.name,
        root: folder.root,
        command: prepared.command,
        pattern,
        cwd: prepared.cwd,
        reason: options.reason,
        serverId: this.serverId,
      });
      this.audit.write({
        type: 'permission',
        folder: folder.name,
        command: prepared.command,
        pattern,
        outcome: 'pending',
        via: 'queue',
        requestId: request.id,
      });
      return { status: 'pending', request };
    }

    if (answer === 'deny' || answer === 'cancel') {
      this.audit.write({
        type: 'permission',
        folder: folder.name,
        command: prepared.command,
        pattern,
        outcome: answer === 'deny' ? 'denied' : 'cancelled',
        via: 'prompt',
      });
      return { status: answer === 'deny' ? 'denied' : 'cancelled' };
    }

    const granted = answer === 'once' ? prepared.command : pattern;
    this.grant(folder, granted, answer, options.reason);
    this.audit.write({
      type: 'permission',
      folder: folder.name,
      command: prepared.command,
      pattern: granted,
      outcome: 'approved',
      scope: answer,
      via: 'prompt',
    });
    return { status: 'approved', scope: answer, pattern: granted };
  }

  grant(folder: FolderPolicy, pattern: string, scope: GrantScope, reason?: string): void {
    if (scope === 'always') {
      this.store.addGrant({ folder: folder.name, root: folder.root, pattern, reason });
    } else if (scope === 'session') {
      const set = this.sessionGrants.get(folder.root) ?? new Set<string>();
      set.add(pattern);
      this.sessionGrants.set(folder.root, set);
    } else {
      const list = this.onceGrants.get(folder.root) ?? [];
      list.push(pattern);
      this.onceGrants.set(folder.root, list);
    }
  }

  getRequest(id: string): PermissionRequest | undefined {
    this.syncRequests();
    return this.store.getRequest(id);
  }

  /** Picks up decisions made from the command line for requests this server filed. */
  syncRequests(): void {
    for (const request of this.store.listRequests()) {
      if (request.serverId !== this.serverId || request.status === 'pending' || request.appliedAt) {
        continue;
      }
      if (request.status === 'approved' && request.scope && request.scope !== 'always') {
        const folder = this.config.folders.find((f) => f.root === request.root);
        if (folder) {
          this.grant(folder, request.scope === 'once' ? request.command : request.pattern, request.scope);
        }
      }
      this.store.updateRequest({ ...request, appliedAt: new Date().toISOString() });
    }
  }

  private consumeOnce(root: string, pattern: string): void {
    const list = this.onceGrants.get(root);
    if (!list) return;
    const index = list.indexOf(pattern);
    if (index >= 0) list.splice(index, 1);
  }

  private resolveCwd(folder: FolderPolicy, subdirectory?: string): string {
    if (!subdirectory || subdirectory === '.') return folder.root;
    const resolved = resolveReal(folder.root, subdirectory);
    if (!isInside(folder.root, resolved)) {
      throw new UserError(`The working directory "${subdirectory}" is outside folder "${folder.name}".`);
    }
    try {
      if (!statSync(resolved).isDirectory()) throw new Error('not a directory');
    } catch {
      throw new UserError(
        `The working directory "${subdirectory}" does not exist in folder "${folder.name}".`,
      );
    }
    return resolved;
  }

  private currentMtime(): number {
    try {
      return statSync(this.config?.sourcePath ?? this.configPath ?? '').mtimeMs;
    } catch {
      return 0;
    }
  }
}
