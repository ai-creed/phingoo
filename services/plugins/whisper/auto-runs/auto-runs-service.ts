import type {
	AutoRunRow,
	AutoRunsState,
} from "../../../../shared/contracts/auto-runs.js";
import type { AutoRun } from "../../../../shared/models/auto-run.js";
import type { PluginRuntimeStatus } from "../../../../shared/models/ecosystem-plugin.js";
import type { AutoRunCli } from "./auto-run-cli.js";
import { supportsAutoRunFacts } from "./auto-run-version.js";

const VISIBLE_INTERVAL_MS = 10_000;
const HIDDEN_INTERVAL_MS = 30_000;
const MAX_PROVISIONAL_READINGS = 2;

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
	now?: () => number;
}): AutoRunsService {
	const now = deps.now ?? (() => Date.now());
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

	function publish(next: AutoRunsState): void {
		state = next;
		for (const cb of listeners) cb(state);
	}

	function discardRuns(): void {
		generation++;
		reading = null;
		rows = [];
		failures = 0;
		lastStartedAt = null;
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
			fail(e instanceof Error ? e.message : String(e));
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
			views.set(viewerId, view);
			schedule();
		},
		dropViewer(viewerId) {
			views.delete(viewerId);
			schedule();
		},
		stop() {
			stopped = true;
			clearTimeout(timer);
			listeners.clear();
		},
	};
}
