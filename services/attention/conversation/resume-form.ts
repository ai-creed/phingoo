import type { AttentionProvider } from "../types.js";

export type ConversationRef = {
	provider: AttentionProvider;
	conversationId: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isConversationId(value: string): boolean {
	return UUID.test(value);
}

// Only these options are known not to change which conversation gets resumed.
// Anything else makes the whole command unrecognized.
const OPTIONS = {
	claude: {
		bare: ["--dangerously-skip-permissions", "--verbose"],
		valued: ["--model", "--permission-mode", "--effort"],
	},
	codex: {
		bare: ["--yolo", "--full-auto"],
		valued: ["-m", "--model", "-s", "--sandbox", "-a", "--ask-for-approval"],
	},
};
// Shell syntax of any kind means the line is more than one plain command.
const PLAIN = /^[A-Za-z0-9._/:=@ \t-]+$/;

/** The conversation a command line resumes, read as data and never run. */
export function parseResumeForm(command: string): ConversationRef | null {
	const line = command.trim();
	if (!PLAIN.test(line)) return null;
	const [program, ...args] = line.split(/[ \t]+/);
	if (program !== "claude" && program !== "codex") return null;
	const { bare, valued } = OPTIONS[program];
	const resumed: string[] = [];
	let subcommand = false;

	for (let i = 0; i < args.length; i++) {
		const arg = args[i] as string;
		// Short options take no `=`: the CLI would read it as part of the value.
		const [name, ...inline] = arg.startsWith("--") ? arg.split("=") : [arg];
		const value = () => (inline.length ? inline.join("=") : args[++i]);
		if (valued.includes(name as string)) {
			const given = value();
			if (!given || given.startsWith("-")) return null;
		} else if (program === "claude" && (name === "--resume" || name === "-r")) {
			resumed.push(value() ?? "");
		} else if (program === "codex" && arg === "resume" && !subcommand) {
			subcommand = true;
		} else if (subcommand && !arg.startsWith("-")) {
			resumed.push(arg);
		} else if (!bare.includes(arg)) {
			return null;
		}
	}
	const [id, second] = resumed;
	return id !== undefined && second === undefined && isConversationId(id)
		? { provider: program, conversationId: id.toLowerCase() }
		: null;
}
