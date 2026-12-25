#!/usr/bin/env bash
# Claude Code hook command used ONLY by the attention benchmark recorder.
# Appends the raw hook payload (stdin, one JSON object) to the session's
# events.jsonl as {"ts":<epoch ms>,"kind":"hook","name":<event>,"data":<payload>}.
# Bash, not node: the timestamp is taken a few ms after Claude Code spawns
# the hook even on a loaded machine. Prints nothing and always exits 0, so it
# never changes what Claude Code does.
t=${EPOCHREALTIME/[.,]/}
ts=${t:0:13}
[ -n "${PHINGOO_BENCH_EVENTS:-}" ] || exit 0
payload=$(tr -d '\n\r')
[ -n "$payload" ] || payload=null
printf '{"ts":%s,"kind":"hook","name":"%s","data":%s}\n' "$ts" "${1:-unknown}" "$payload" >>"$PHINGOO_BENCH_EVENTS" 2>/dev/null
exit 0
