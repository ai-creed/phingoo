# phingoo-attention — Gemini CLI extension

Lets [Phingoo](https://ai-creed.dev/projects/phingoo/) (or the standalone
`phingoo-notify` CLI) know when a Gemini CLI session **needs you** or is
**done** — from Gemini CLI's own hooks, with zero model tokens.

## What it does

Registers one command hook for each of: `SessionStart`, `BeforeAgent`,
`BeforeTool`, `AfterTool`, `Notification` (tool permission), `AfterAgent`,
`SessionEnd`. Each hook appends the event to
`~/.phingoo/attention/spool/gemini.jsonl`, prints `{}` (Gemini CLI requires a
JSON reply; an empty object changes nothing) and exits 0.

- Nothing is sent off your machine. No network, no dependencies, no scripts
  beyond the one-line `sh` command in [`hooks/hooks.json`](hooks/hooks.json).
- It never blocks or changes what Gemini CLI does.

## Install

```
gemini extensions install <this repository or a local path to agent-plugins/gemini-cli>
```

Status of this bundle: written from the hooks and extension reference shipped
inside Gemini CLI 0.74.1; it has not been run in a logged-in Gemini CLI.

## Remove

```
gemini extensions uninstall phingoo-attention
```

Then, if you want, delete `~/.phingoo/attention/` (the spooled events).

## Licence

Not decided yet — see the note in [`../README.md`](../README.md). (LICENSE
placeholder: the project owner has to choose one before this is published.)
