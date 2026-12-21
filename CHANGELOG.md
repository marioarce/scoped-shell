# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0] - 2026-12-21

### Added

- The audit log records the name and version of the MCP client, and rotates at 5 MiB, keeping three older files.
- `run_command` declares an output schema and returns structured content (exit code, signal, timing, stdout, stderr, truncation) in addition to the text result.
- `server.json` manifest and `mcpName` in `package.json` for the MCP registry.

### Changed

- Commands now receive a filtered environment by default (`inheritEnv: "safe"`), so secrets such as access tokens in the server's environment are not passed to every allowed command. Use `passEnv` to pass specific variables, or `inheritEnv: "all"` to restore the previous behavior.
- Node.js 22.13 or later is required.
- Updated `cross-spawn` to 8.0.0.

### Fixed

- Running commands are stopped, with their child processes, when the server receives SIGINT, SIGTERM or SIGHUP or when the client closes stdin, instead of being left running. The server also stops its commands and exits with an error after an unexpected error or an unhandled promise rejection.
- Path restriction now also checks values attached to short options (`-o/path`), `NAME=/path` arguments and `file://` URLs.

## [1.0.0-beta] - 2026-12-14

### Added

- MCP server over stdio with the tools `list_folders`, `list_allowed_commands`, `check_command`, `run_command`, `request_permission` and `get_permission_request`.
- Configuration file with 1..N folders, each with its own allow and deny command patterns, timeout, output limit and environment variables.
- Command patterns with a trailing `*` for any remaining arguments, `*` for a single argument, and `*`/`?` wildcards inside an argument.
- Commands run without a shell; unquoted shell operators are rejected.
- Working directory and path arguments locked to the folder, with symbolic links resolved.
- Built-in deny rules (`sudo`, `su`, `doas`, `runas`) and global deny rules that no permission can override.
- Permission flow: prompts in clients that support elicitation (allow once, for the session, or always), and a queue approved from the terminal with `scoped-shell-mcp approve`.
- Permanent permissions stored in `~/.scoped-shell/grants.json`, with `grants` and `revoke` commands.
- JSON-lines audit log of commands, decisions and permissions.
- Command line: `init`, `validate`, `check`, `pending`, `approve`, `deny`, `grants`, `revoke`.
- JSON schema for the configuration file.
- Windows support: case-insensitive executable matching without extensions, `.cmd`/`.bat` tools such as `npm`, cmd.exe built-ins (`dir`, `type`, `copy`, ...) with safe quoting, PowerShell cmdlets passed as literal arguments, the `powershell` setting, and case-insensitive environment variables.
- Built-in deny rules for PowerShell cmdlets that run arbitrary code (`Invoke-Expression`, `Invoke-Command`, `Invoke-Item`, `Start-Process`, `Set-ExecutionPolicy`).
- Automatic configuration reload when the file changes.
- Queued permission messages show the approval command for the way the server was started (`npx`, a global install, or a local build).
- Configuration errors that explain settings placed at the top level instead of in `defaults` or a folder.

[Unreleased]: https://github.com/marioarce/scoped-shell/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/marioarce/scoped-shell/compare/v1.0.0-beta...v1.0.0
[1.0.0-beta]: https://github.com/marioarce/scoped-shell/releases/tag/v1.0.0-beta
