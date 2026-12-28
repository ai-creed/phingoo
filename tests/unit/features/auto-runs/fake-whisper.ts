import { vi } from "vitest";
import type { AutoRunTurnResult } from "../../../../shared/contracts/auto-runs.js";
import type { AutoRunEntry } from "../../../../shared/models/auto-run.js";

export type FakeEntry = AutoRunEntry & { id: number };
export type TurnRequest = {
	runId: string;
	turnId: string;
	before: string | null;
};

const SAID: AutoRunEntry = {
	at: new Date(2026, 11, 9, 19, 0).toISOString(),
	actor: "claude",
	kind: "message",
	text: "same",
};

/** Turns that only grow, read in pages whose cursors name their oldest entry. */
export function fakeWhisper(pageSize = 50) {
	// Oldest first; ids rise with the position.
	const turns = new Map<string, FakeEntry[]>();
	const held: (() => void)[] = [];
	let serial = 0;
	let holding = false;

	const listOf = (turnId: string) => {
		const list = turns.get(turnId) ?? [];
		turns.set(turnId, list);
		return list;
	};

	function page({ turnId, before }: TurnRequest): AutoRunTurnResult {
		const list = listOf(turnId);
		const older =
			before === null
				? list
				: list.filter((entry) => entry.id < Number(before.slice(1)));
		const entries = older.slice(-pageSize).reverse();
		return {
			ok: true,
			entries,
			nextCursor:
				older.length > pageSize ? `c${entries.at(-1)!.id}` : (null as null),
		};
	}

	const read = vi.fn((request: TurnRequest): Promise<AutoRunTurnResult> => {
		// Taken now: a held answer keeps what whisper had when it was asked.
		const result = page(request);
		if (!holding) return Promise.resolve(result);
		return new Promise((resolve) => held.push(() => resolve(result)));
	});

	return {
		read,
		/** Appends entries, oldest first. */
		add(turnId: string, count = 1, over: Partial<AutoRunEntry> = {}) {
			for (let i = 0; i < count; i++) {
				listOf(turnId).push({ ...SAID, ...over, id: ++serial });
			}
		},
		ids: (turnId: string) =>
			listOf(turnId)
				.map((entry) => entry.id)
				.reverse(),
		hold() {
			holding = true;
		},
		release() {
			holding = false;
			for (const answer of held.splice(0)) answer();
		},
		calls: (turnId: string) =>
			read.mock.calls
				.map(([request]) => request)
				.filter((request) => request.turnId === turnId),
	};
}

export const failed: AutoRunTurnResult = {
	ok: false,
	message: "The database is busy; try again.",
};
