import type {
	AutoRunDetail,
	AutoRunDetailEvent,
	AutoRunJump,
	AutoRunPeekEvent,
	AutoRunPeekStatus,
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
import {
	followSessionLog,
	resolveSessionLog,
	type LogFollower,
} from "./session-log-follower.js";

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

export const messageOf = (e: unknown) =>
	e instanceof Error ? e.message : String(e);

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

async function toDetail(
	show: AutoRunShow,
	origins: Origins,
	isInside: (sessionLog: string) => Promise<boolean>,
): Promise<{ detail: AutoRunDetail; logs: Map<string, string> }> {
	const read = await Promise.all(
		show.agents.map(async ({ sessionLog, ...agent }) => {
			let peek: AutoRunPeekStatus = "unavailable";
			if (!agent.alive) peek = "ended";
			else if (sessionLog === null) peek = "no-log";
			else if (await isInside(sessionLog)) peek = "attached";
			return { view: { ...agent, peek }, sessionLog };
		}),
	);
	const agents = read.map(({ view }) => view);
	// The logs to follow, by agent in whisper's order. Their paths stay on this side.
	const logs = new Map(
		read.flatMap(({ view, sessionLog }): [string, string][] =>
			view.peek === "attached" ? [[view.agent, sessionLog as string]] : [],
		),
	);
	const detail: AutoRunDetail = {
		run: factsOf(show.run),
		agents,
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
	return { detail, logs };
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
	/** The last screen of each agent of an open run, to the viewers that have it open. */
	onPeek(cb: (viewerId: number, event: AutoRunPeekEvent) => void): () => void;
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
type Reading = {
	listed: Map<string, Listed>;
	readAt: number;
};
/** A build that gave no rows. A failed list counts as a build of its own. */
type Failure = {
	order: number;
	reading: Reading | null;
	message: string;
	failedAt: number;
};
type Peek = { sessionLog: string; follower: LogFollower };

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
	stateRoot: string;
	follow?: typeof followSessionLog;
	resolveLog?: typeof resolveSessionLog;
	now?: () => number;
	wait?: (ms: number) => Promise<void>;
}): AutoRunsService {
	const now = deps.now ?? (() => Date.now());
	const wait =
		deps.wait ??
		((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const follow = deps.follow ?? followSessionLog;
	const resolveLog = deps.resolveLog ?? resolveSessionLog;
	const peekListeners = new Set<
		(viewerId: number, event: AutoRunPeekEvent) => void
	>();
	// The followers of each open run, by agent.
	const peeks = new Map<string, Map<string, Peek>>();
	// The restarts each open run's last show reported.
	const restartsShown = new Map<string, number>();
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
	let listFailed = false;

	let timer: NodeJS.Timeout | undefined;
	let listRunning = false;
	let lastStartedAt: number | null = null;
	// Bumped when the runs are thrown away, so that a read in flight is ignored.
	let generation = 0;
	// Builds can end in any order; what is shown goes by the order they began in.
	let buildsStarted = 0;
	let buildShown = 0;
	// The failures since the shown build, newest first and one per reading. Two
	// are as many as matter.
	let failures: Failure[] = [];

	let showTimer: NodeJS.Timeout | undefined;
	let showing: string | null = null;
	// When each open run's last show started; a run without an entry is due now.
	const shownAt = new Map<string, number>();
	let lastTurnRead: Promise<unknown> = Promise.resolve();

	function publish(next: AutoRunsState): void {
		state = next;
		tell(listeners, state);
	}

	function tellPeek(event: AutoRunPeekEvent): void {
		for (const [viewerId, view] of views) {
			if (view.runId === event.runId) tell(peekListeners, viewerId, event);
		}
	}

	function startPeek(
		ofRun: Map<string, Peek>,
		runId: string,
		agent: string,
		sessionLog: string,
	): void {
		const current = () => peeks.get(runId)?.get(agent) === peek;
		const peek: Peek = {
			sessionLog,
			follower: follow({
				sessionLog,
				stateRoot: deps.stateRoot,
				onBytes: (kind, bytes) => {
					if (current()) tellPeek({ runId, agent, kind, bytes, at: now() });
				},
				onLost: () => {
					if (!current()) return;
					ofRun.delete(agent);
					tellPeek({ runId, agent, kind: "unavailable" });
				},
			}),
		};
		ofRun.set(agent, peek);
	}

	function stopPeeks(runId: string): void {
		for (const { follower } of peeks.get(runId)?.values() ?? [])
			follower.stop();
		peeks.delete(runId);
		restartsShown.delete(runId);
	}

	function stopAllPeeks(): void {
		for (const runId of peeks.keys()) stopPeeks(runId);
	}

	/** Makes the run's followers match the logs its latest show allows. */
	function attachPeeks(
		runId: string,
		logs: Map<string, string>,
		restarts: number,
	): void {
		// whisper appends a restarted session to the same log.
		const restarted = restarts > (restartsShown.get(runId) ?? restarts);
		restartsShown.set(runId, restarts);
		const ofRun = peeks.get(runId) ?? new Map<string, Peek>();
		peeks.set(runId, ofRun);
		for (const [agent, { sessionLog, follower }] of ofRun) {
			if (!restarted && logs.get(agent) === sessionLog) continue;
			follower.stop();
			ofRun.delete(agent);
			tellPeek({ runId, agent, kind: "closed" });
		}
		for (const [agent, sessionLog] of logs) {
			if (!ofRun.has(agent)) startPeek(ofRun, runId, agent, sessionLog);
		}
	}

	/** A viewer that joins has seen none of the bytes, so each log starts over. */
	function restartPeeks(runId: string): void {
		const ofRun = peeks.get(runId) ?? new Map<string, Peek>();
		for (const [agent, { sessionLog, follower }] of ofRun) {
			follower.stop();
			startPeek(ofRun, runId, agent, sessionLog);
		}
	}

	function discardRuns(): void {
		generation++;
		stopAllPeeks();
		reading = null;
		rows = [];
		failures = [];
		lastStartedAt = null;
		shownAt.clear();
	}

	const readable = () => !stopped && version !== null && !tooOld;

	/** Tells whether something begun now still counts: false once the runs are thrown away. */
	function begin(): () => boolean {
		const startedIn = generation;
		return () => readable() && startedIn === generation;
	}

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
		const wanted = begin();
		const result = await deps.cli.list(wanted);
		listRunning = false;
		if (wanted()) {
			if (result.ok) {
				listFailed = false;
				const before = reading;
				reading = {
					listed: holdProvisional(result.data, reading),
					readAt: now(),
				};
				showChanged(before, reading);
				void build(reading);
			} else if (result.reason === "too-old" && version !== null) {
				tooOld = true;
				discardRuns();
				publish({ kind: "too-old", version });
			} else {
				listFailed = true;
				fail(++buildsStarted, null, result.message);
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
		for (const runId of peeks.keys()) {
			if (!open.has(runId)) stopPeeks(runId);
		}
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

	/** An open run whose state changed is due now: its last show is out of date. */
	function showChanged(before: Reading | null, after: Reading): void {
		for (const runId of openRunIds()) {
			const was = before?.listed.get(runId)?.run.state;
			const is = after.listed.get(runId)?.run.state;
			if (was && is && was !== is) shownAt.delete(runId);
		}
		scheduleShow();
	}

	async function show(runId: string): Promise<void> {
		showing = runId;
		shownAt.set(runId, now());
		const wanted = begin();
		const { event, logs } = await readDetail(runId, wanted);
		showing = null;
		if (wanted()) {
			for (const [viewerId, view] of views) {
				if (view.runId === runId) tell(detailListeners, viewerId, event);
			}
			if (event.ok && logs && openRunIds().has(runId)) {
				attachPeeks(runId, logs, event.detail.run.restarts);
			}
		}
		scheduleShow();
	}

	async function readDetail(
		runId: string,
		wanted: () => boolean,
	): Promise<{ event: AutoRunDetailEvent; logs?: Map<string, string> }> {
		const failure = (message: string) => ({
			event: { runId, ok: false as const, failedAt: now(), message },
		});
		try {
			const result = await deps.cli.show(runId, wanted);
			if (!result.ok) return failure(result.message);
			// whisper exits 0 on a busy database and leaves the phases out.
			if (result.data.phases.length === 0)
				return failure("whisper's database is busy");
			const { detail, logs } = await toDetail(
				result.data,
				await deps.origins(),
				async (sessionLog) =>
					(await resolveLog(sessionLog, deps.stateRoot)) !== null,
			);
			return { event: { runId, ok: true, readAt: now(), detail }, logs };
		} catch (e) {
			return failure(messageOf(e));
		}
	}

	async function turnPage(
		wanted: () => boolean,
		runId: string,
		turnId: string,
		before: string | null,
	): Promise<AutoRunTurnResult> {
		try {
			if (!wanted()) return UNREADABLE_TURN;
			let result = await deps.cli.turn(runId, turnId, before, wanted);
			if (!result.ok && result.message.includes(BUSY_TURN_MESSAGE)) {
				await wait(BUSY_RETRY_MS);
				if (!wanted()) return UNREADABLE_TURN;
				result = await deps.cli.turn(runId, turnId, before, wanted);
			}
			if (!wanted()) return UNREADABLE_TURN;
			return result.ok
				? { ok: true, ...result.data }
				: { ok: false, message: result.message };
		} catch (e) {
			return { ok: false, message: messageOf(e) };
		}
	}

	function fail(order: number, of: Reading | null, message: string): void {
		// Changed workspaces build a reading more than once.
		const again = failures.find((failure) => of && failure.reading === of);
		if (again && again.order > order) return;
		failures = failures
			.filter((failure) => failure !== again)
			.concat({ order, reading: of, message, failedAt: now() })
			.sort((a, b) => b.order - a.order)
			.slice(0, 2);
		if (listFailed && failures.length > 1) reading = null;
		publishFailure();
	}

	function publishFailure(): boolean {
		const [last, another] = failures;
		if (!last) return false;
		// A newer build has the say, unless they keep failing one after another or
		// the failure is on the board: older rows must not take its place.
		const isShown = state.kind === "error";
		if (!another && !isShown && last.order < buildsStarted) return false;
		if (another) rows = [];
		const { message, failedAt } = last;
		publish({ kind: "error", message, failedAt, sidebarRuns: rows });
		return true;
	}

	async function build(from: Reading): Promise<void> {
		const order = ++buildsStarted;
		const wanted = begin();
		const outdated = () => !wanted() || order < buildShown;
		try {
			const [built, shownRoot] = await Promise.all([
				deps.buildRows([...from.listed.values()].map((listed) => listed.run)),
				deps.shownRoot().catch(() => null),
			]);
			if (outdated()) return;
			buildShown = order;
			failures = failures.filter((failure) => failure.order > order);
			rows = built;
			if (publishFailure()) return;
			publish({ kind: "ready", runs: rows, readAt: from.readAt, shownRoot });
		} catch (e) {
			if (!outdated()) fail(order, from, messageOf(e));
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
			// After a failed list the reading is no longer current.
			if (reading !== null && !listFailed) void build(reading);
		},
		refresh() {
			lastStartedAt = null;
			schedule();
		},
		setView(viewerId, view) {
			const { runId } = view;
			const joined = runId !== null && runId !== views.get(viewerId)?.runId;
			// A run this viewer newly opened is read at once.
			if (joined && runId !== showing) shownAt.delete(runId);
			views.set(viewerId, view);
			if (joined) restartPeeks(runId);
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
		onPeek(cb) {
			peekListeners.add(cb);
			return () => peekListeners.delete(cb);
		},
		readTurn(runId, turnId, before) {
			const wanted = begin();
			const result = lastTurnRead.then(() =>
				turnPage(wanted, runId, turnId, before),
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
			deps.cli.stop();
			stopAllPeeks();
			listeners.clear();
			detailListeners.clear();
			peekListeners.clear();
		},
	};
}
