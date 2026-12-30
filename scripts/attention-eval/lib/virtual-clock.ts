// Time that moves only when told to, for replaying recordings and for tests.
import type { AttentionClock } from "../../../services/attention/candidate-tracker.js";

export type VirtualClock = AttentionClock & {
	/** Runs the timers due by `time` in time order, each at its own deadline. */
	advanceTo(time: number): void;
	/** Wakes late, as after a sleeping machine: every due timer runs at `time`. */
	jumpTo(time: number): void;
	pendingTimers(): number;
};

export function virtualClock(start: number = 0): VirtualClock {
	const timers = new Map<number, { at: number; fn: () => void }>();
	let time = start;
	let lastHandle = 0;

	function advanceTo(target: number): void {
		for (;;) {
			// The map keeps insertion order, so timers due together run in the
			// order they were set.
			let next: [number, { at: number; fn: () => void }] | null = null;
			for (const entry of timers) {
				if (entry[1].at <= target && (!next || entry[1].at < next[1].at)) {
					next = entry;
				}
			}
			if (!next) break;
			timers.delete(next[0]);
			time = Math.max(time, next[1].at);
			next[1].fn();
		}
		time = Math.max(time, target);
	}

	return {
		now: () => time,
		setTimer(fn, delayMs) {
			timers.set(++lastHandle, { at: time + Math.max(0, delayMs), fn });
			return lastHandle;
		},
		clearTimer(handle) {
			timers.delete(handle as number);
		},
		advanceTo,
		jumpTo(target) {
			time = Math.max(time, target);
			advanceTo(target);
		},
		pendingTimers: () => timers.size,
	};
}
