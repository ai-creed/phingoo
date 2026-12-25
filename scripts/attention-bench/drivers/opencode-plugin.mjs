// opencode plugin used by the attention benchmark: appends the bus events
// that describe the session's run state to the recording's events.jsonl as
// RAW hook events (`{ ts, kind: "hook", name: <event.type>, data: <event> }`).
import { appendFileSync } from "node:fs";

const KEEP =
	/^(?:session\.(?:status|idle|error|created|deleted|compacted)|permission\.|question\.)/;

export const PhingooAttentionBench = async () => ({
	event: async ({ event }) => {
		const file = process.env.PHINGOO_EVENTS_FILE;
		if (!file || !event || !KEEP.test(event.type)) return;
		try {
			appendFileSync(
				file,
				`${JSON.stringify({ ts: Date.now(), kind: "hook", name: event.type, data: event })}\n`,
			);
		} catch {
			// never break the agent because the recorder went away
		}
	},
});
