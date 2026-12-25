// Builds the one-line shell command an agent CLI runs as a hook.
//
// Contract of that command (every clause is tested in
// tests/unit/attention/hook-command.test.ts by actually running it):
// - dependency-free POSIX sh + coreutils (mkdir, wc, mv, head, tr, date);
// - appends exactly one line `{ts,cli,event,tsid,payload}` to
//   `<attention dir>/spool/<cli>.jsonl` and writes nothing else to disk;
// - never talks to the network, never needs the app to be running;
// - always exits 0 and prints nothing (or the CLI's required empty reply),
//   so it can never block, fail or alter the agent's turn;
// - bounds its own growth: the payload is capped and the spool file is
//   rotated to `<cli>.jsonl.1` once it passes `SPOOL_ROTATE_BYTES`.
//
// The script contains no single quote so it can be wrapped in `sh -c '…'`
// whatever shell the CLI uses to launch hooks (sh, bash, zsh, fish).

/** `$0` of every hook we install; also how we recognize our own entries. */
export const HOOK_TAG = "phingoo-attention-hook";
export const HOOK_VERSION = 1;
export const HOOK_MARKER = `${HOOK_TAG}-v${HOOK_VERSION}`;

export const SPOOL_ROTATE_BYTES = 4 * 1024 * 1024;
export const HOOK_PAYLOAD_CAP_BYTES = 64 * 1024;

const SAFE_ID = /^[A-Za-z0-9._-]+$/;

function assertSafe(kind: string, value: string): void {
	if (!SAFE_ID.test(value)) {
		throw new Error(`unsafe ${kind} for a hook command: ${value}`);
	}
}

function spoolScript(cli: string, event: string, readPayload: string): string {
	assertSafe("cli", cli);
	assertSafe("event", event);
	const steps = [
		// `${…}` below is shell syntax, not a JS template
		'd="${PHINGOO_ATTENTION_DIR:-$HOME/.phingoo/attention}/spool"',
		`f="$d/${cli}.jsonl"`,
		'[ -d "$d" ] || mkdir -p "$d"',
		`[ "$(wc -c <"$f")" -gt ${SPOOL_ROTATE_BYTES} ] && mv -f "$f" "$f.1"`,
		readPayload,
		`printf "{\\"ts\\":%s,\\"cli\\":\\"${cli}\\",\\"event\\":\\"${event}\\",\\"tsid\\":\\"%s\\",\\"payload\\":%s}\\n" "$(date +%s)" "\${PHINGOO_TERMINAL_SESSION_ID:-}" "\${p:-null}" >>"$f"`,
	];
	// Braces + redirect: a missing spool file or read-only disk stays silent.
	return `{ ${steps.join("; ")}; } 2>/dev/null`;
}

export type HookCommandOptions = {
	cli: string;
	event: string;
	/**
	 * Text the CLI requires on stdout for a no-op hook. Claude Code, Codex and
	 * Qwen want silence; Gemini CLI documents "always output valid JSON".
	 */
	reply?: string | null;
};

/** Hook that receives its JSON payload on stdin (Claude, Gemini, Qwen, Codex hooks). */
export function buildStdinHookCommand(opts: HookCommandOptions): string {
	const script = spoolScript(
		opts.cli,
		opts.event,
		`p=$(head -c ${HOOK_PAYLOAD_CAP_BYTES} | tr -d "\\n\\r")`,
	);
	if (opts.reply && !/^[{}[\]A-Za-z0-9:, ]*$/.test(opts.reply)) {
		throw new Error("unsafe hook reply");
	}
	const tail = opts.reply ? `echo "${opts.reply}"` : "true";
	return `sh -c '${script}; ${tail}' ${HOOK_MARKER}`;
}

/**
 * The script of a hook that receives its JSON payload as the LAST argument
 * (Codex `notify`). Any arguments before it are a previously configured
 * notifier, which is run afterwards with the same payload: chained, never
 * replaced.
 */
export function buildArgvHookScript(cli: string, event: string): string {
	return `${spoolScript(
		cli,
		event,
		'for a; do p=$a; done; p=$(printf %s "$p" | head -c ' +
			`${HOOK_PAYLOAD_CAP_BYTES} | tr -d "\\n\\r")`,
	)}; [ $# -gt 1 ] && exec "$@"; true`;
}

/** argv form: `[...this, ...previousNotifier]`; the CLI appends the JSON. */
export function buildArgvHookCommand(cli: string, event: string): string[] {
	return ["sh", "-c", buildArgvHookScript(cli, event), HOOK_MARKER];
}

export function isPhingooHookCommand(command: unknown): boolean {
	return typeof command === "string" && command.includes(HOOK_TAG);
}
