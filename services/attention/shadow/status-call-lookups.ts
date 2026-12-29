import type { AttentionClock } from "../candidate-tracker.js";
import { findStatusCall } from "../conversation/read-turn-reply.js";
import type { ConversationRef } from "../conversation/resume-form.js";
import {
	mayStartRead,
	nextReadDue,
	READS_END_MS,
} from "../transcript-read-times.js";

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
 * Looks for the transcript's record of one terminal's status reports. Each call
 * in it answers for one report only.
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

	/**
	 * Searches overlap, since each has its two seconds from the report on. The
	 * answers keep the order of the reports: the last one is what holds.
	 */
	find(query: StatusCallQuery): Promise<StatusCallResult> {
		const result = Promise.all([this.search(query), this.last]).then(
			([found]) => found,
		);
		this.last = result.catch(() => {});
		return result;
	}

	/** Cuts every wait short; `stillBound` then says what became of each report. */
	cancel(): void {
		for (const done of [...this.waits.values()]) done();
	}

	private async search({
		stillBound,
		...query
	}: StatusCallQuery): Promise<StatusCallResult> {
		const openedAt = this.clock.now();
		const elapsed = () => this.clock.now() - openedAt;
		for (;;) {
			if (!stillBound()) return "unbound";
			const lastStart = elapsed();
			if (!mayStartRead(lastStart)) return "not-found";
			const callId = await this.within(
				READS_END_MS - lastStart,
				findStatusCall({
					...query,
					home: this.home,
					used: this.used,
					mayRead: () => mayStartRead(elapsed()),
				}).catch(() => null),
			);
			if (!stillBound()) return "unbound";
			if (elapsed() >= READS_END_MS) return "not-found";
			// Another search can have taken it since the file was read.
			if (callId !== null && !this.used.has(callId)) {
				this.used.add(callId);
				return "found";
			}
			const due = nextReadDue(lastStart, elapsed());
			if (due === null) return "not-found";
			await this.within(due - elapsed());
		}
	}

	/** Null once the time is up or the wait is cut short, if not `answer` first. */
	private within<T>(
		delayMs: number,
		answer?: Promise<T | null>,
	): Promise<T | null> {
		return new Promise((resolve) => {
			const done = (value: T | null) => {
				this.clock.clearTimer(handle);
				this.waits.delete(handle);
				resolve(value);
			};
			const handle = this.clock.setTimer(
				() => done(null),
				Math.max(0, delayMs),
			);
			this.waits.set(handle, () => done(null));
			void answer?.then(done);
		});
	}
}
