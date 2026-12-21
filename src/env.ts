import { mergeEnv } from './windows.js';

/**
 * Names of variables that commands usually need and that carry no secrets.
 * Anything that grants access, such as SSH_AUTH_SOCK (a handle to the user's
 * SSH agent), is left out and must be opted into with passEnv.
 */
const SAFE_NAMES = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LANGUAGE',
  'TERM',
  'TZ',
  'TMPDIR',
  'TMP',
  'TEMP',
  'PWD',
  'COLORTERM',
  'NO_COLOR',
  // Windows.
  'SYSTEMROOT',
  'SYSTEMDRIVE',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'USERPROFILE',
  'USERNAME',
  'USERDOMAIN',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'PROGRAMW6432',
  'COMMONPROGRAMFILES',
  'COMMONPROGRAMFILES(X86)',
  'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS',
  'OS',
];

const SAFE_PREFIXES = ['LC_'];

export type InheritEnv = 'safe' | 'all';

export interface EnvOptions {
  /** `safe` passes only common non-secret variables; `all` passes everything. */
  inherit: InheritEnv;
  /** Extra variable names to pass through from the server's environment. */
  pass: readonly string[];
  /** Variables set by the configuration; they always win. */
  extra: Record<string, string>;
}

/**
 * Builds the environment for a command. By default the server's own environment
 * is filtered, so secrets such as access tokens in the client's environment are
 * not handed to every allowed command.
 */
export function buildEnv(
  parent: NodeJS.ProcessEnv,
  options: EnvOptions,
  windows = process.platform === 'win32',
): NodeJS.ProcessEnv {
  if (options.inherit === 'all') return mergeEnv(parent, options.extra, windows);
  const fold = (name: string): string => (windows ? name.toUpperCase() : name);
  const allowed = new Set([...SAFE_NAMES, ...options.pass].map(fold));
  const base: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value === undefined) continue;
    const key = fold(name);
    if (allowed.has(key) || SAFE_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      base[name] = value;
    }
  }
  return mergeEnv(base, options.extra, windows);
}
