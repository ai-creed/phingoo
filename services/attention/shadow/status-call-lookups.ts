import { type AttentionClock, REPLY_RETRY_MS } from "../candidate-tracker.js";
import { findStatusCall } from "../conversation/read-turn-reply.js";
import type { ConversationRef } from "../conversation/resume-form.js";

const LOOKUP_LIMIT_MS = 2_000;

export type StatusCallQuery = {
	ref: ConversationRef;
	notBefore: number;
	state: string;
	atMs: number;
	/** A call made by then belongs to an earlier report. */
	after?: number;
	/** False once the answer could no longer be this terminal's. */
	stillBound: () => boolean;
};

export type StatusCallResult = "found" | "not-found" | "unbound";

/**
 * Looks for the transcript's record of one terminal's status reports, one
 * report at a time, so that each call in it answers for one report only.
 */
export class StatusCallLookups {
	private last: Promise<unknown> = Promise.resolve();
	/** Ends each wait in progress, by its timer. */
	private readonly waits = new Map<unknown, () => void>();

	constructor(
		private readonly home: string,
		private readonly clock: AttentionClock,
		/** Shared by every terminal: a conversation can move between them. */
		private readonly used: Set<string>,
	) {}

	find(query: StatusCallQuery): Promise<StatusCallResult> {
		const result = this.last.then(() => this.search(query));
		this.last = result.catch(() => {});
		return result;
	}

	/** Cuts every wait short; `stillBound` then says what became of each report. */
	cancel(): void {
		for (const [handle, done] of this.waits) {
			this.clock.clearTimer(handle);
			done();
		}
		this.waits.clear();
	}

	private async search({
		stillBound,
		...query
	}: StatusCallQuery): Promise<StatusCallResult> {
		const startedAt = this.clock.now();
		for (let slot = 0; ; ) {
			if (!stillBound()) return "unbound";
			const late = this.clock.now() - startedAt - LOOKUP_LIMIT_MS;
			// The wait for a try can end long after the try was due.
			if (late >= REPLY_RETRY_MS) return "not-found";
			const callId = await findStatusCall({
				...query,
				home: this.home,
				used: this.used,
			}).catch(() => null);
			if (!stillBound()) return "unbound";
			if (callId !== null) {
				this.used.add(callId);
				return "found";
			}
			const elapsed = this.clock.now() - startedAt;
			slot = Math.max(slot + 1, Math.ceil(elapsed / REPLY_RETRY_MS));
			const offset = slot * REPLY_RETRY_MS;
			if (offset > LOOKUP_LIMIT_MS) return "not-found";
			await this.wait(offset - elapsed);
		}
	}

	private wait(delayMs: number): Promise<void> {
		return new Promise((done) => {
			const handle = this.clock.setTimer(
				() => {
					this.waits.delete(handle);
					done();
				},
				Math.max(0, delayMs),
			);
			this.waits.set(handle, done);
		});
	}
}
