# phingoo-attention — Codex plugin

Lets [Phingoo](https://ai-creed.dev/projects/phingoo/) (or the standalone
`phingoo-notify` CLI) know when a Codex session **needs you** or is **done**
— from Codex's own lifecycle hooks, with zero model tokens.

## What it does

Registers one command hook for each of: `SessionStart`, `UserPromptSubmit`,
`PreToolUse`, `PermissionRequest`, `PostToolUse`, `Stop`, `Interrupt`,
`SessionEnd`. Each hook appends
the event to `~/.phingoo/attention/spool/codex.jsonl` and exits 0.

- Nothing is sent off your machine. No network, no dependencies, no scripts
  beyond the one-line `sh` command in [`hooks/hooks.json`](hooks/hooks.json).
- It never blocks or changes what Codex does.

## Install

```
codex plugin marketplace add <this repository or a local path to agent-plugins>
codex plugin add phingoo-attention@phingoo
```

Codex asks you to **review and trust** hooks before it runs them: open
`/hooks` in Codex once after installing.

Status of this bundle: Codex 0.180.0 accepts the marketplace and installs the
plugin. In a non-interactive `codex exec` run the hooks did not fire (they
were not yet trusted); we have not observed them firing after the review
step. The app's installer additionally sets Codex's `notify` program, which
needs no review and was observed working.

## Remove

```
codex plugin remove phingoo-attention@phingoo
```

Then, if you want, delete `~/.phingoo/attention/` (the spooled events).

## Licence

Not decided yet — see the note in [`../README.md`](../README.md). (LICENSE
placeholder: the project owner has to choose one before this is published.)
