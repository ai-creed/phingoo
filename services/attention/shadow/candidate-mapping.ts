import type { CandidateState } from "../types.js";

/** The state the app would show for a candidate's; `null` claims nothing. */
export function toLiveState(
	s: CandidateState,
): "active" | "waiting" | "ready" | "failed" | null {
	switch (s) {
		case "working":
			return "active";
		case "explicit-waiting":
		case "conversational-waiting":
			return "waiting";
		case "ready":
		case "failed":
			return s;
		case "idle":
		case "unknown":
			return null;
	}
}
