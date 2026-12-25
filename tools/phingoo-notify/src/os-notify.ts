import { spawn as nodeSpawn } from "node:child_process";

// How the standalone notifier reaches the user. Every channel is best
// effort and none can throw into the agent's terminal.

export type NotifyChannel = "os" | "bell" | "osc9" | "osc777";
export const ALL_CHANNELS: readonly NotifyChannel[] = [
	"os",
	"bell",
	"osc9",
	"osc777",
];

export type Notice = {
	state: "waiting" | "failed" | "done";
	title: string;
	body: string;
};

export type NotifierDeps = {
	platform: NodeJS.Platform;
	env: Record<string, string | undefined>;
	/** Write to the user's terminal (escape sequences, bell). */
	writeTerminal: (data: string) => void;
	/** Launch an OS notification helper; must not throw. */
	spawn: (command: string, args: string[]) => void;
};

// eslint-disable-next-line no-control-regex -- stripping them is the point
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

/** Control characters would let a prompt's text inject terminal escapes. */
export function plain(text: string, max = 200): string {
	const t = text.replace(CONTROL_CHARS, " ").replace(/\s+/g, " ").trim();
	return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Inside tmux an OSC only reaches the outer terminal through passthrough. */
function wrapForMultiplexer(seq: string, env: NotifierDeps["env"]): string {
	if (!env.TMUX) return seq;
	return `\u001bPtmux;${seq.split("\u001b").join("\u001b\u001b")}\u001b\\`;
}

export function osc9(notice: Notice): string {
	return `\u001b]9;${plain(`${notice.title}: ${notice.body}`)}\u0007`;
}

export function osc777(notice: Notice): string {
	const title = plain(notice.title).replace(/;/g, ",");
	return `\u001b]777;notify;${title};${plain(notice.body)}\u0007`;
}

/**
 * Channels used when the user did not choose: an OS notification plus the
 * terminal bell everywhere, and the terminal's own notification escape only
 * where the terminal is known to implement it (an unknown OSC is ignored by
 * most terminals, but "most" is not a reason to write one blindly).
 */
export function defaultChannels(
	env: Record<string, string | undefined>,
): NotifyChannel[] {
	const channels: NotifyChannel[] = ["os", "bell"];
	const program = env.TERM_PROGRAM ?? "";
	if (/^(iTerm\.app|WezTerm|ghostty)$/i.test(program) || env.KITTY_WINDOW_ID) {
		channels.push("osc9");
	} else if (env.VTE_VERSION || /^(rxvt|foot)/.test(env.TERM ?? "")) {
		channels.push("osc777");
	}
	return channels;
}

export function parseChannels(value: string): NotifyChannel[] {
	const out: NotifyChannel[] = [];
	for (const part of value
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean)) {
		if (part === "none") return [];
		if (!ALL_CHANNELS.includes(part as NotifyChannel)) {
			throw new Error(
				`unknown notification channel "${part}" (use ${ALL_CHANNELS.join(", ")} or none)`,
			);
		}
		out.push(part as NotifyChannel);
	}
	return out;
}

function osCommand(
	notice: Notice,
	platform: NodeJS.Platform,
): [string, string[]] | null {
	const title = plain(notice.title);
	const body = plain(notice.body);
	if (platform === "darwin") {
		const q = (s: string) =>
			`"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
		return [
			"osascript",
			["-e", `display notification ${q(body)} with title ${q(title)}`],
		];
	}
	if (platform === "linux") {
		return [
			"notify-send",
			[
				"-a",
				"Phingoo",
				"-u",
				notice.state === "done" ? "normal" : "critical",
				"--",
				title,
				body,
			],
		];
	}
	// Windows: no dependency-free toast; the bell / OSC channels still work.
	return null;
}

export function createNotifier(
	channels: readonly NotifyChannel[],
	deps: NotifierDeps,
): (notice: Notice) => void {
	return (notice) => {
		for (const channel of channels) {
			try {
				if (channel === "bell") deps.writeTerminal("\u0007");
				else if (channel === "osc9")
					deps.writeTerminal(wrapForMultiplexer(osc9(notice), deps.env));
				else if (channel === "osc777")
					deps.writeTerminal(wrapForMultiplexer(osc777(notice), deps.env));
				else {
					const cmd = osCommand(notice, deps.platform);
					if (cmd) deps.spawn(cmd[0], cmd[1]);
				}
			} catch {
				// a missing notify-send must not disturb the wrapped agent
			}
		}
	};
}

export function realSpawn(command: string, args: string[]): void {
	try {
		const child = nodeSpawn(command, args, { stdio: "ignore", detached: true });
		child.on("error", () => {});
		child.unref();
	} catch {
		// helper not installed
	}
}
