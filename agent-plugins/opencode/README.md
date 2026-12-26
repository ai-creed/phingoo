# opencode-phingoo-attention — opencode plugin

Lets [Phingoo](https://ai-creed.dev/projects/phingoo/) (or the standalone
`phingoo-notify` CLI) know when an opencode session **needs you**, is
**done** or **failed** — from opencode's own event bus, with zero model
tokens.

## What it does

Subscribes to opencode's `session.*`, `permission.*` and `question.*` events
and appends one line per event to `~/.phingoo/attention/spool/opencode.jsonl`.
It records the event type, session id, working directory and the state
fields (status, which permission is asked, an error name) — never prompts,
model output, file contents or tool arguments.

- Nothing is sent off your machine. One file,
  [`phingoo-attention.js`](phingoo-attention.js): no network, no dependencies,
  no install scripts.
- It never blocks or changes what opencode does; every error is swallowed.

## Install

Copy `phingoo-attention.js` into your opencode plugin directory:

```
mkdir -p ~/.config/opencode/plugin
cp phingoo-attention.js ~/.config/opencode/plugin/
```

(opencode loads `{plugin,plugins}/*.{ts,js}` from its config directory.)

Status of this bundle: run in a real opencode (`opencode-ai` 1.19.6, `opencode
run`, scripted stand-in model): the plugin was auto-loaded from the plugin
directory and spooled `session.created`, `session.status` (busy/idle) and
`session.idle`. The permission and question events are taken from
`@opencode-ai/sdk` 1.19.6 and unit-tested; they were not triggered in that run.

## Remove

```
rm ~/.config/opencode/plugin/phingoo-attention.js
```

Then, if you want, delete `~/.phingoo/attention/` (the spooled events).

## Licence

Not decided yet — see the note in [`../README.md`](../README.md). (LICENSE
placeholder: the project owner has to choose one before this is published to
npm or a plugin index.)
