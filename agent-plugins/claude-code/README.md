# phingoo-attention — Claude Code plugin

Lets [Phingoo](https://ai-creed.dev/projects/phingoo/) (or the standalone
`phingoo-notify` CLI) know when a Claude Code session **needs you**, is
**done** or **failed** — from Claude Code's own hooks, with zero model tokens.

## What it does

Registers one command hook for each of: `SessionStart`, `UserPromptSubmit`,
`PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `PermissionRequest`,
`Notification`, `Stop`, `StopFailure`, `SubagentStop`, `SessionEnd`. Each hook
appends the event to `~/.phingoo/attention/spool/claude.jsonl` and exits 0.

- Nothing is sent off your machine. No network, no dependencies, no scripts
  beyond the one-line `sh` command in [`hooks/hooks.json`](hooks/hooks.json).
- It never blocks or changes what Claude does.
- Requires Claude Code 2.1.358 or newer (the version this event list was run
  against). On older versions use the app's installer, which only registers
  the events your version accepts.

## Install

```
/plugin marketplace add <this repository>
/plugin install phingoo-attention@phingoo
```

or, for a local checkout: `claude --plugin-dir /path/to/agent-plugins/claude-code`.

## Remove

```
/plugin uninstall phingoo-attention@phingoo
```

Then, if you want, delete `~/.phingoo/attention/` (the spooled events).

## Licence

Not decided yet — see the note in [`../README.md`](../README.md). (LICENSE
placeholder: the project owner has to choose one before this is published to
a marketplace.)
