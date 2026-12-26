import type { AutoRunFacts } from "../../../../shared/contracts/auto-runs";
import { healthOf, type RunHealth } from "./health";

type Tone = "danger" | "warning" | "info";

const NO_REASON = "whisper gives no reason.";
const WORKTREE_LEFT = "Its worktree is still here to review, merge or remove.";

const TONES: Partial<Record<RunHealth["key"], Tone>> = {
	parked: "warning",
	quiet: "warning",
	halted: "danger",
	stalled: "danger",
	lost: "danger",
	setup: "danger",
	finished: "info",
	canceled: "info",
	limit: "info",
};

function titleOf(health: RunHealth, age: string | null): string {
	if (health.key === "quiet") return age ? `Quiet for ${age}` : "Quiet";
	if (health.key === "limit") {
		const words = "Waiting on a usage limit";
		return age ? `${words} for ${age}` : words;
	}
	const words = health.word[0].toUpperCase() + health.word.slice(1);
	return age ? `${words} ${age} ago` : words;
}

function fixedSentence(
	run: AutoRunFacts,
	key: RunHealth["key"],
	age: string | null,
): string {
	switch (key) {
		case "finished":
		case "canceled":
			return WORKTREE_LEFT;
		case "quiet": {
			const holder = run.turn?.agent ?? "An agent";
			return age
				? `${holder} holds the turn and has shown no activity for ${age}.`
				: `${holder} holds the turn, and whisper reports it as quiet.`;
		}
		case "limit":
			return "The run resumes by itself when the limit resets.";
		default:
			return NO_REASON;
	}
}

export function bannerOf(
	run: AutoRunFacts,
	age: string | null,
): { title: string; text: string; tone: Tone } | null {
	const health = healthOf(run);
	const tone = TONES[health.key];
	if (!tone) return null;
	return {
		title: titleOf(health, age),
		text: run.reason ?? fixedSentence(run, health.key, age),
		tone,
	};
}
