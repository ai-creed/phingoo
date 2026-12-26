# Phingoo attention plugins

Small bundles that install Phingoo's **attention hooks** through each coding
agent's own plugin system. They do one thing: every time the agent starts a
turn, runs a tool, asks for permission, finishes or fails, a hook appends one
line to a local file:

```
~/.phingoo/attention/spool/<agent>.jsonl
```

The [Phingoo app](https://ai-creed.dev/projects/phingoo/) and the standalone
`phingoo-notify` CLI read that file to tell you which agent needs you. The
agent never has to "report" anything, so this costs zero model tokens.

| Agent       | Bundle         | How it is loaded                                          | Checked against                                                                                                               |
| ----------- | -------------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `claude-code/` | plugin (`.claude-plugin/plugin.json`, `hooks/hooks.json`) | `claude plugin validate` passes; hooks observed firing in a real Claude Code 2.1.358 session                                  |
| Codex       | `codex/`       | plugin (`.codex-plugin/plugin.json`, `hooks/hooks.json`)  | `codex plugin marketplace add` + `codex plugin add` accept it (0.180.0); hooks not observed firing (below)                    |
| Gemini CLI  | `gemini-cli/`  | extension (`gemini-extension.json`, `hooks/hooks.json`)   | written from the docs and loader bundled with Gemini CLI 0.74.1; not run (no login available)                                 |
| opencode    | `opencode/`    | plugin file (`phingoo-attention.js`)                      | auto-loaded and spooling session events in a real `opencode run` (1.19.6, scripted model); permission events unit-tested only |

## What these plugins do and do not do

- They write **only** to `~/.phingoo/attention/spool/` (override with
  `PHINGOO_ATTENTION_DIR`). Each file is capped: it is rotated once at 4 MB,
  so at most ~8 MB per agent is ever kept.
- They send **nothing off your machine**: no network calls, no telemetry, no
  dependencies, no install scripts. Every hook is one `sh` command you can
  read in `hooks/hooks.json`.
- They cannot block, slow down or change the agent: the hook always exits 0,
  prints nothing the agent acts on, and has a 5 second timeout.
- The spooled line is the hook payload the agent itself produced (capped at
  64 KB), so it can contain your prompt text and tool inputs — the same data
  the agent already stores in its own transcript in your home directory. The
  opencode plugin writes state fields only.

If you also use the app's built-in "install hooks" (or `phingoo-notify
install-hooks`), you do not need a plugin for that agent. Having both is
harmless — events are simply reported twice.

## Licence — needs a decision

The Phingoo app is licensed FSL-1.1-ALv2. **No licence has been chosen for
these plugin bundles yet**, and there is deliberately no LICENSE file here:
marketplaces generally expect an OSI licence (MIT / Apache-2.0) for listed
plugins, which is a decision for the project owner, not something to default
silently. Until a LICENSE is added here, the repository's licence applies.

## Regenerating

`hooks/hooks.json` in `claude-code/`, `codex/` and `gemini-cli/` are generated
from the same code the app's installer uses:

```
npx tsx --tsconfig scripts/tsconfig.tsx.json scripts/generate-agent-plugins.ts
```
