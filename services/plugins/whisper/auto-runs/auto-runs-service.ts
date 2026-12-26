import type {
	AutoRunDetail,
	AutoRunDetailEvent,
	AutoRunJump,
	AutoRunRow,
	AutoRunsState,
	AutoRunTurnResult,
} from "../../../../shared/contracts/auto-runs.js";
import type {
	AutoRun,
	AutoRunShow,
} from "../../../../shared/models/auto-run.js";
import type { PluginRuntimeStatus } from "../../../../shared/models/ecosystem-plugin.js";
import type { AutoRunCli } from "./auto-run-cli.js";
import { supportsAutoRunFacts } from "./auto-run-version.js";
import { factsOf, jumpFor, type Origins } from "./origins.js";

const VISIBLE_INTERVAL_MS = 10_000;
const HIDDEN_INTERVAL_MS = 30_000;
const MAX_PROVISIONAL_READINGS = 2;
const SHOW_INTERVAL_MS = 10_000;
const BUSY_RETRY_MS = 1_000;
// whisper's own words for a turn read that a lock stopped.
const BUSY_TURN_MESSAGE = "The database is busy";

const UNREADABLE_TURN: AutoRunTurnResult = {
	ok: false,
	message: "auto-runs can't be read right now",
};

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

function tell<A extends unknown[]>(
	listeners: Set<(...args: A) => void>,
	...args: A
): void {
	for (const cb of listeners) {
		try {
			cb(...args);
		} catch (e) {
			console.error("[auto-runs] listener failed", e);
		}
	}
}

function toDetail(show: AutoRunShow, origins: Origins): AutoRunDetail {
	return {
		run: factsOf(show.run),
		agents: show.agents.map(({ sessionLog, ...agent }) => {
			let peek: AutoRunDetail["agents"][number]["peek"] = "unavailable";
			if (!agent.alive) peek = "ended";
			else if (sessionLog === null) peek = "no-log";
			return { ...agent, peek };
		}),
		phases: show.phases,
		history: show.history.map((item) => ({
			kind: item.kind,
			at: item.at,
			reason: item.reason ?? null,
			message: item.message ?? null,
			number: item.number ?? null,
			originName: origins.name(item.origin ?? null),
		})),
	};
}

export type AutoRunsService = {
	getState(): AutoRunsState;
	onState(cb: (state: AutoRunsState) => void): () => void;
	/** Called on every registry snapshot. Snapshots also come from other plugins and from live-feed changes, so one alone never re-checks a too-old whisper. */
	setPluginStatus(status: PluginRuntimeStatus): void;
	/** A whisper probe ran to its end, not one answered from the probe cache. The next setPluginStatus re-checks a whisper found too old by its output. */
	pluginProbed(): void;
	workspacesChanged(): void; // rebuilds the rows from the last reading, runs no command
	refresh(): void;
	setView(
		viewerId: number,
		view: { visible: boolean; runId: string | null },
	): void;
	dropViewer(viewerId: number): void;
	onRunDetail(
		cb: (viewerId: number, event: AutoRunDetailEvent) => void,
	): () => void;
	retryRun(viewerId: number, runId: string): void;
	readTurn(
		runId: string,
		turnId: string,
		before: string | null,
	): Promise<AutoRunTurnResult>;
	/** Built from the terminals of this moment, not from the last reading. */
	jumpTarget(runId: string): Promise<AutoRunJump | null>;
	stop(): void;
};

type Listed = { run: AutoRun; provisionalReadings: number };
type Reading = { listed: Map<string, Listed>; readAt: number };

/** A busy database hides the phase and may misreport the state for one call. */
function holdProvisional(
	runs: AutoRun[],
	previous: Reading | null,
): Map<string, Listed> {
	return new Map(
		runs.map((run) => {
			const before = previous?.listed.get(run.id);
			const keep =
				run.phase === null &&
				before !== undefined &&
				before.run.phase !== null &&
				before.provisionalReadings < MAX_PROVISIONAL_READINGS;
			return [
				run.id,
				keep
					? {
							run: before.run,
							provisionalReadings: before.provisionalReadings + 1,
						}
					: { run, provisionalReadings: 0 },
			];
		}),
	);
}

export function createAutoRunsService(deps: {
	cli: AutoRunCli;
	buildRows: (runs: AutoRun[]) => Promise<AutoRunRow[]>;
	shownRoot: () => Promise<string | null>;
	origins: () => Promise<Origins>;
	now?: () => number;
	wait?: (ms: number) => Promise<void>;
}): AutoRunsService {
	const now = deps.now ?? (() => Date.now());
	const wait =
		deps.wait ??
		((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const detailListeners = new Set<
		(viewerId: number, event: AutoRunDetailEvent) => void
	>();
	const listeners = new Set<(state: AutoRunsState) => void>();
	const views = new Map<number, { visible: boolean; runId: string | null }>();

	let state: AutoRunsState = { kind: "loading" };
	let version: string | null = null; // of the healthy plugin; null when it is not
	let tooOld = false;
	let probed = false;
	let stopped = false;

	let reading: Reading | null = null;
	let rows: AutoRunRow[] = [];
	let failures = 0;

	let timer: NodeJS.Timeout | undefined;
	let listRunning = false;
	let lastStartedAt: number | null = null;
	// Bumped when the runs are thrown away, so that a read in flight is ignored.
	let generation = 0;
	let buildsStarted = 0;
	let buildApplied = 0;

	let showTimer: NodeJS.Timeout | undefined;
	let showing: string | null = null;
	// When each open run's last show started; a run without an entry is due now.
	const shownAt = new Map<string, number>();
	let lastTurnRead: Promise<unknown> = Promise.resolve();

	function publish(next: AutoRunsState): void {
		state = next;
		tell(listeners, state);
	}

	function discardRuns(): void {
		generation++;
		reading = null;
		rows = [];
		failures = 0;
		lastStartedAt = null;
		shownAt.clear();
	}

	const readable = () => !stopped && version !== null && !tooOld;

	function schedule(): void {
		clearTimeout(timer);
		if (stopped || version === null || tooOld || listRunning) return;
		const interval = [...views.values()].some((view) => view.visible)
			? VISIBLE_INTERVAL_MS
			: HIDDEN_INTERVAL_MS;
		const delay = lastStartedAt === null ? 0 : lastStartedAt + interval - now();
		if (delay > 0) timer = setTimeout(() => void list(), delay);
		else void list();
	}

	async function list(): Promise<void> {
		clearTimeout(timer);
		listRunning = true;
		lastStartedAt = now();
		const startedIn = generation;
		const result = await deps.cli.list();
		listRunning = false;
		if (startedIn === generation && !stopped) {
			if (result.ok) {
				failures = 0;
				reading = {
					listed: holdProvisional(result.data, reading),
					readAt: now(),
				};
				void build(reading);
			} else if (result.reason === "too-old" && version !== null) {
				tooOld = true;
				discardRuns();
				publish({ kind: "too-old", version });
			} else {
				fail(result.message);
			}
		}
		schedule();
	}

	function openRunIds(): Set<string> {
		return new Set([...views.values()].flatMap((view) => view.runId ?? []));
	}

	/** Starts the show that is due first, or sets the timer for it. */
	function scheduleShow(): void {
		clearTimeout(showTimer);
		const open = openRunIds();
		for (const runId of shownAt.keys()) {
			// A run reopened during its own show gets that show's answer.
			if (!open.has(runId) && runId !== showing) shownAt.delete(runId);
		}
		if (!readable() || showing !== null) return;
		let next: { runId: string; dueAt: number } | undefined;
		for (const runId of open) {
			const startedAt = shownAt.get(runId);
			const dueAt =
				startedAt === undefined ? -Infinity : startedAt + SHOW_INTERVAL_MS;
			if (!next || dueAt < next.dueAt) next = { runId, dueAt };
		}
		if (!next) return;
		const delay = next.dueAt - now();
		if (delay > 0) showTimer = setTimeout(scheduleShow, delay);
		else void show(next.runId);
	}

	async function show(runId: string): Promise<void> {
		showing = runId;
		shownAt.set(runId, now());
		const startedIn = generation;
		const event = await readDetail(runId);
		showing = null;
		if (startedIn === generation && !stopped) {
			for (const [viewerId, view] of views) {
				if (view.runId === runId) tell(detailListeners, viewerId, event);
			}
		}
		scheduleShow();
	}

	async function readDetail(runId: string): Promise<AutoRunDetailEvent> {
		const failure = (message: string): AutoRunDetailEvent => ({
			runId,
			ok: false,
			failedAt: now(),
			message,
		});
		try {
			const result = await deps.cli.show(runId);
			if (!result.ok) return failure(result.message);
			// whisper exits 0 on a busy database and leaves the phases out.
			if (result.data.phases.length === 0)
				return failure("whisper's database is busy");
			const detail = toDetail(result.data, await deps.origins());
			return { runId, ok: true, readAt: now(), detail };
		} catch (e) {
			return failure(messageOf(e));
		}
	}

	async function turnPage(
		startedIn: number,
		runId: string,
		turnId: string,
		before: string | null,
	): Promise<AutoRunTurnResult> {
		const outdated = () => !readable() || startedIn !== generation;
		try {
			if (outdated()) return UNREADABLE_TURN;
			let result = await deps.cli.turn(runId, turnId, before);
			if (!result.ok && result.message.includes(BUSY_TURN_MESSAGE)) {
				await wait(BUSY_RETRY_MS);
				if (outdated()) return UNREADABLE_TURN;
				result = await deps.cli.turn(runId, turnId, before);
			}
			if (outdated()) return UNREADABLE_TURN;
			return result.ok
				? { ok: true, ...result.data }
				: { ok: false, message: result.message };
		} catch (e) {
			return { ok: false, message: messageOf(e) };
		}
	}

	function fail(message: string): void {
		failures++;
		// Builds still running belong to readings older than this failure.
		buildApplied = ++buildsStarted;
		if (failures > 1) {
			reading = null;
			rows = [];
		}
		publish({ kind: "error", message, failedAt: now(), sidebarRuns: rows });
	}

	async function build(from: Reading): Promise<void> {
		const order = ++buildsStarted;
		const startedIn = generation;
		const outdated = () =>
			stopped || startedIn !== generation || order < buildApplied;
		try {
			const [built, shownRoot] = await Promise.all([
				deps.buildRows([...from.listed.values()].map((listed) => listed.run)),
				deps.shownRoot().catch(() => null),
			]);
			if (outdated()) return;
			buildApplied = order;
			rows = built;
			publish({ kind: "ready", runs: rows, readAt: from.readAt, shownRoot });
		} catch (e) {
			if (outdated()) return;
			fail(messageOf(e));
		}
	}

	return {
		getState: () => state,
		onState(cb) {
			listeners.add(cb);
			return () => listeners.delete(cb);
		},
		setPluginStatus(status) {
			const freshProbe = probed;
			probed = false;
			if (status.state !== "on-healthy") {
				const same =
					JSON.stringify(state) === JSON.stringify({ kind: "plugin", status });
				version = null;
				tooOld = false;
				discardRuns();
				if (!same) publish({ kind: "plugin", status });
				schedule();
				scheduleShow();
				return;
			}
			const wasHealthy = version !== null;
			const changed = version !== status.version;
			version = status.version;
			if (!supportsAutoRunFacts(version)) {
				tooOld = true;
				if (changed) {
					discardRuns();
					publish({ kind: "too-old", version });
				}
			} else {
				if (tooOld && (changed || freshProbe)) {
					tooOld = false;
					lastStartedAt = null;
				}
				if (!wasHealthy && state.kind !== "loading")
					publish({ kind: "loading" });
			}
			schedule();
			scheduleShow();
		},
		pluginProbed() {
			probed = true;
		},
		workspacesChanged() {
			// After a failed read the rows are no longer current.
			if (reading !== null && failures === 0) void build(reading);
		},
		refresh() {
			lastStartedAt = null;
			schedule();
		},
		setView(viewerId, view) {
			const { runId } = view;
			// A run this viewer newly opened is read at once.
			if (
				runId !== null &&
				runId !== views.get(viewerId)?.runId &&
				runId !== showing
			)
				shownAt.delete(runId);
			views.set(viewerId, view);
			schedule();
			scheduleShow();
		},
		dropViewer(viewerId) {
			views.delete(viewerId);
			schedule();
			scheduleShow();
		},
		onRunDetail(cb) {
			detailListeners.add(cb);
			return () => detailListeners.delete(cb);
		},
		retryRun(viewerId, runId) {
			if (views.get(viewerId)?.runId !== runId) return;
			shownAt.delete(runId);
			scheduleShow();
		},
		readTurn(runId, turnId, before) {
			const startedIn = generation;
			const result = lastTurnRead.then(() =>
				turnPage(startedIn, runId, turnId, before),
			);
			lastTurnRead = result;
			return result;
		},
		async jumpTarget(runId) {
			const row = rows.find((candidate) => candidate.run.id === runId);
			if (!row) return null;
			const origins = await deps.origins();
			return jumpFor(row.run, row.workspace, origins)?.target ?? null;
		},
		stop() {
			stopped = true;
			clearTimeout(timer);
			clearTimeout(showTimer);
			listeners.clear();
			detailListeners.clear();
		},
	};
}
