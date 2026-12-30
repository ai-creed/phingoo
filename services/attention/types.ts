export type AttentionProvider = "claude" | "codex";

/** What a person would see in the terminal now: the rendered viewport, not the byte stream. */
export type ScreenFrame = {
	cols: number;
	rows: number;
	/** Viewport lines top to bottom; spaces the program wrote are kept. */
	lines: readonly string[];
	cursorRow: number;
	cursorCol: number;
	altScreen: boolean;
	/** Set by the program (OSC 0/2), if it has set one. */
	title: string | null;
};

/** `menu`: a live dialog that names neither a known picker nor a known request. */
export type ScreenState =
	| "working"
	| "waiting"
	| "menu"
	| "idle"
	| "failed"
	| "exited"
	| "unknown";

export type ScreenReading = {
	state: ScreenState;
	rule: string;
	/** A shell's prompt can look the same: it is no proof of an agent. */
	shellLike?: true;
	/** Set when the last words of a CLI are on the screen: this agent's or an earlier one's. */
	exit?: {
		rule: string;
		/** The first and the last row of each such line, from the top. */
		lines: readonly { first: number; last: number }[];
		/** What the screen below the last one says. */
		otherwise: ScreenReading;
	};
};

/** How long a screen reading must hold before it is believed (ms). */
export type SettleTimes = Record<
	"working" | "waiting" | "idle" | "failed",
	number
>;

export type ScreenReader = {
	provider: AttentionProvider;
	settle: SettleTimes;
	read(frame: ScreenFrame): ScreenReading;
};

export type CandidateState =
	| "working"
	| "explicit-waiting"
	| "conversational-waiting"
	| "ready"
	| "failed"
	| "idle"
	| "unknown";

export type AttentionVerdict = {
	state: CandidateState;
	rule: string;
	since: number;
	emittedAt: number;
	generation: number;
	turn: number;
};
