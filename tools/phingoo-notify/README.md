# phingoo-notify

A tiny command-line tool that tells you when a coding agent **needs you**,
has **finished** or has **failed** — without the agent spending a single
token on it. It is the detector of the
[Phingoo app](https://ai-creed.dev/projects/phingoo/), packaged to run in any
terminal, with or without the app.

```
phingoo-notify run -- claude            # wrap an agent; get notified when it needs you
phingoo-notify run -- codex
phingoo-notify watch                    # follow agents running in other terminals
phingoo-notify install-hooks --dry-run  # show what the hook installer would change
phingoo-notify install-hooks            # install the hooks (reversible)
phingoo-notify uninstall-hooks
phingoo-notify status
```

## How it works

- **`run`** starts the agent in a pseudo-terminal and passes every byte
  through to your terminal unchanged. A headless copy of the screen is read
  by the same rules the app uses (per-agent adapters over the _rendered_
  screen, not the byte stream). If the agent's hooks are installed, they are
  used as well. Exit code is the agent's.
- **`watch`** follows sessions it did not start: from the hook spool
  (`~/.phingoo/attention/spool/`) and from transcript files (Claude Code,
  Codex). Without hooks a permission prompt cannot be seen this way — agents
  write it to the transcript only once you have answered — so `watch` tells
  you when no hooks are installed.
- **Notifications**: an OS notification (`notify-send` on Linux, `osascript`
  on macOS), the terminal bell, and the terminal's own notification escape
  (OSC 9 / OSC 777) where the terminal is known to support it. Choose with
  `--notify os,bell,osc9,osc777` or `--notify none`; `--no-done` keeps only
  "needs you" and "failed".
- Nothing leaves your machine. No network calls, no telemetry.

## Hooks

`install-hooks` adds one-line shell hooks to the user configuration of the
agents it finds (Claude Code, Codex, Gemini CLI, Qwen Code). It is
idempotent, keeps your own hooks and settings, takes a backup before every
write (`~/.phingoo/attention/hook-installer/backups/`), refuses to touch a
file it cannot parse, and `uninstall-hooks` removes exactly what it added —
restoring the original bytes when the file was not edited in between.
`--dry-run` prints the diff and writes nothing.

## Build

From the Phingoo repository:

```
pnpm build:notify        # -> tools/phingoo-notify/dist/phingoo-notify.mjs
node tools/phingoo-notify/dist/phingoo-notify.mjs --help
```

The bundle needs Node 20+ and one native dependency, `node-pty`.

## Known limits

- Windows: `run` relies on node-pty's ConPTY support and has not been run
  there; there is no OS toast (bell / OSC only); the hooks need a POSIX `sh`.
- Detection quality per agent is whatever the adapters in the app achieve;
  an agent without an adapter falls back to generic rules.
- `watch` has no screen: state comes from hooks and transcripts only.

## Licence

Part of the Phingoo repository (FSL-1.1-ALv2). Whether this tool is published
separately, and under which licence, is an open decision for the project owner.
