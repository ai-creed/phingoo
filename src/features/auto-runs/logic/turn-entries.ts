import type { AutoRunTurnResult } from "../../../../shared/contracts/auto-runs";
import type { AutoRunEntry } from "../../../../shared/models/auto-run";

export type TurnEntries = {
	status: "idle" | "reading" | "ready" | "failed";
	entries: AutoRunEntry[];
	nextCursor: string | null;
	/** The shown entries are older than the last refresh, which failed. */
	stale?: boolean;
};

type Page = { entries: AutoRunEntry[]; nextCursor: string | null };
type Operation = "refresh" | "earlier";

type Turn = {
	pages: Page[];
	running: Operation | null;
	// Each until its own read succeeds: neither brings what the other lacks.
	refreshFailed: boolean;
	earlierFailed: boolean;
	// Asked for while something was read that does not bring it: read next, once.
	waits: Record<Operation, boolean>;
	// No refresh that began after the turn's end has succeeded yet.
	owesLast: boolean;
	view: TurnEntries;
};

const UNREAD: TurnEntries = { status: "idle", entries: [], nextCursor: null };

export type TurnEntriesStore = ReturnType<typeof createTurnEntries>;

/**
 * The entries of one run's turns, one operation per turn at a time. whisper's
 * cursors are an entry's only identity, so pages are never joined by comparing
 * entries: two of them can be equal in every field.
 */
export function createTurnEntries(
	read: (
		turnId: string,
		before: string | null,
	) => Promise<AutoRunTurnResult> | undefined,
) {
	const turns = new Map<string, Turn>();
	const listeners = new Set<() => void>();
	let attached = false;
	let version = 0;
	let open: ReadonlySet<string> = new Set();
	let newest: string | null = null;
	let running = false;

	function turnOf(turnId: string): Turn {
		let turn = turns.get(turnId);
		if (!turn) {
			turn = {
				pages: [],
				running: null,
				refreshFailed: false,
				earlierFailed: false,
				waits: { refresh: false, earlier: false },
				owesLast: false,
				view: UNREAD,
			};
			turns.set(turnId, turn);
		}
		return turn;
	}

	function publish(turn: Turn) {
		const unread = turn.pages.length === 0;
		let status: TurnEntries["status"] = "ready";
		if (unread && turn.running) status = "reading";
		else if (turn.refreshFailed || turn.earlierFailed) status = "failed";
		turn.view = {
			status,
			entries: turn.pages.flatMap((page) => page.entries),
			nextCursor: turn.pages.at(-1)?.nextCursor ?? null,
			stale: turn.refreshFailed && !unread,
		};
		version++;
		for (const listener of listeners) listener();
	}

	async function page(turnId: string, before: string | null): Promise<Page> {
		const result = await read(turnId, before);
		if (!result?.ok) throw new Error(result?.message);
		return { entries: result.entries, nextCursor: result.nextCursor };
	}

	/** The shown pages as whisper has them now. */
	async function fresh(turnId: string, shown: Page[]): Promise<Page[]> {
		const first = await page(turnId, null);
		// The same oldest entry: the pages after the first have not moved.
		if (shown[0] && first.nextCursor === shown[0].nextCursor) {
			return [first, ...shown.slice(1)];
		}
		const pages = [first];
		let cursor = first.nextCursor;
		while (attached && cursor !== null && pages.length < shown.length) {
			const next = await page(turnId, cursor);
			pages.push(next);
			cursor = next.nextCursor;
		}
		return pages;
	}

	async function start(turnId: string, turn: Turn, operation: Operation) {
		turn.waits[operation] = false;
		turn.running = operation;
		publish(turn);
		let pages: Page[] | null = null;
		try {
			if (operation === "refresh") {
				pages = await fresh(turnId, turn.pages);
			} else {
				const older = await page(turnId, turn.pages.at(-1)!.nextCursor);
				pages = [...turn.pages, older];
			}
		} catch {
			pages = null;
		}
		turn.running = null;
		if (!attached) return;
		if (pages) turn.pages = pages;
		if (operation === "earlier") {
			turn.earlierFailed = pages === null;
		} else {
			turn.refreshFailed = pages === null;
			if (pages && !turn.waits.refresh) turn.owesLast = false;
			if (pages?.at(-1)?.nextCursor === null) turn.earlierFailed = false;
		}
		publish(turn);

		if (turn.waits.refresh && open.has(turnId)) {
			refresh(turnId);
		} else if (turn.waits.earlier) {
			turn.waits.earlier = false;
			earlier(turnId);
		}
	}

	/** Reads now, or once after a running read of the other kind. */
	function ask(turnId: string, turn: Turn, operation: Operation) {
		if (!attached) return;
		if (!turn.running) void start(turnId, turn, operation);
		else if (turn.running !== operation) turn.waits[operation] = true;
	}

	function refresh(turnId: string) {
		ask(turnId, turnOf(turnId), "refresh");
	}

	function earlier(turnId: string) {
		const turn = turns.get(turnId);
		if (turn?.pages.at(-1)?.nextCursor) ask(turnId, turn, "earlier");
	}

	/** Reads what an expanded turn still lacks: its first page, a repeat of what failed, or a last refresh. */
	function openTurn(turnId: string) {
		const turn = turnOf(turnId);
		if (turn.pages.length === 0 || turn.refreshFailed || turn.owesLast) {
			refresh(turnId);
		}
		if (turn.earlierFailed) earlier(turnId);
	}

	return {
		get: (turnId: string): TurnEntries => turns.get(turnId)?.view ?? UNREAD,
		open: openTurn,
		earlier,
		/** The turns that are expanded now. */
		setOpen(turnIds: Iterable<string>) {
			const before = open;
			open = new Set(turnIds);
			for (const turnId of open) {
				if (!before.has(turnId)) openTurn(turnId);
			}
		},
		/** What one `show` reported. */
		observe(nextNewest: string | null, nextRunning: boolean) {
			const ended = nextNewest !== newest || (running && !nextRunning);
			// Only a turn that has been read can end up without its handback.
			const last = ended && newest !== null ? turns.get(newest) : undefined;
			if (last) {
				last.owesLast = true;
				// Also after a refresh that runs: that one began before the end.
				if (last.running) last.waits.refresh = true;
			}
			newest = nextNewest;
			running = nextRunning;
			for (const turnId of open) {
				const turn = turns.get(turnId);
				// A routine refresh does not wait: the next show brings another.
				const isDue = running && turnId === newest && !turn?.running;
				if (isDue || turn?.owesLast) refresh(turnId);
			}
		},
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		version: () => version,
		attach() {
			attached = true;
		},
		/** No read starts after this, and a late answer changes nothing. */
		detach() {
			attached = false;
		},
	};
}
