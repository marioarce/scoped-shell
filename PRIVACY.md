# Privacy Policy

scoped-shell is a program that runs on your own computer. It has no servers, no accounts and no telemetry.

## What it does with data

- **No data is sent anywhere.** The server talks to your MCP client over standard input and output on your machine. It makes no network requests of its own.
- **No analytics or tracking.** It doesn't collect usage statistics, crash reports or identifiers, and it has no way to phone home.
- **The commands you allow can use the network.** A program you allow (for example `git push` or `npm install`) behaves as that program normally does. That traffic comes from the program, not from scoped-shell, and is governed by that program's own privacy terms.

## What it stores locally

Everything is kept in `~/.scoped-shell/` (or the folder named by `SCOPED_SHELL_HOME`):

| File          | Contents                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------- |
| `config.json` | Your configuration: folders, command patterns and options.                                        |
| `grants.json` | Permissions you granted permanently.                                                              |
| `requests/`   | Queued permission requests, until you approve or deny them.                                       |
| `audit.log`   | Each command, decision and permission, with the MCP client name and version. Output isn't logged. |

You can read, edit or delete these files at any time. The audit log can be turned off with `auditLog: false`. It rotates at 5 MiB and keeps three older files.

## What your MCP client sees

The output of the commands you allow is returned to your MCP client, and from there it may be handled by the AI service you use with that client. Allow only commands whose output you are comfortable sharing, and review that service's privacy policy.

## Contact

Questions about this policy can be raised in the [issue tracker](https://github.com/marioarce/scoped-shell/issues). For security problems, see [SECURITY.md](SECURITY.md).
