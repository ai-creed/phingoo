import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	AutoRunDetailEvent,
	AutoRunJump,
} from "../../../../shared/contracts/auto-runs";
import type { AutoRunShow } from "../../../../shared/models/auto-run";
import type { PluginRuntimeStatus } from "../../../../shared/models/ecosystem-plugin";
import type { AutoRunRead } from "../../../../services/plugins/whisper/auto-runs/auto-run-cli";
import { createOrigins } from "../../../../services/plugins/whisper/auto-runs/origins";
import { makeRow, makeRun, makeShow } from "../helpers/make-auto-run-json";
import { makeAutoRunsService } from "../helpers/make-auto-runs-service";

type ShowResult = AutoRunRead<AutoRunShow>;
type TurnResult = AutoRunRead<{ entries: []; nextCursor: string | null }>;

const A = "ar_20261209170705_aaaaaaaa";
const B = "ar_20261209170705_bbbbbbbb";
const BUSY = "The database is busy; try again.";

const healthy: PluginRuntimeStatus = {
	state: "on-healthy",
	version: "0.25.0",
	limited: false,
};
const off: PluginRuntimeStatus = { state: "installed-off", version: "0.25.0" };

const shown = (runId: string, over: Partial<AutoRunShow> = {}): ShowResult => ({
	ok: true,
	data: makeShow(makeRun({ id: runId }), over),
});
const failed = (message: string) =>
	({ ok: false, reason: "failed", message }) as const;
const page: TurnResult = {
	ok: true,
	data: { entries: [], nextCursor: "c1" },
};

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const settle = () => wait(0);
const open = (runId: string | null) => ({ visible: true, runId });

function start(over: Parameters<typeof makeAutoRunsService>[0] = {}) {
	const made = makeAutoRunsService(over);
	const events: [number, AutoRunDetailEvent][] = [];
	made.service.onRunDetail((viewerId, event) => events.push([viewerId, event]));
	made.service.setPluginStatus(healthy);
	return { ...made, events };
}

/** The run of each show, with the time it started. */
function recordShows(show: ReturnType<typeof makeAutoRunsService>["show"]) {
	const started: [string, number][] = [];
	show.mockImplementation(async (runId) => {
		started.push([runId, Date.now()]);
		return shown(runId);
	});
	return started;
}

const detailOf = (event: AutoRunDetailEvent) => {
	if (!event.ok) throw new Error(event.message);
	return event.detail;
};

beforeEach(() => {
	vi.useFakeTimers({ now: 0 });
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("createAutoRunsService: an open run", () => {
	it("re-reads show every 10 s while a run is open", async () => {
		const { service, show, events } = start();
		const started = recordShows(show);
		await wait(3_000);
		service.setView(1, open(A));
		await wait(25_000);
		service.setView(1, open(null));
		await wait(60_000);
		expect(started).toEqual([
			[A, 3_000],
			[A, 13_000],
			[A, 23_000],
		]);
		expect(events.map(([viewer, event]) => [viewer, event.runId])).toEqual([
			[1, A],
			[1, A],
			[1, A],
		]);
		expect(events[0][1]).toMatchObject({ ok: true, readAt: 3_000 });
	});

	it.each([
		["at once", false, [4_000, 14_000, 24_000, 30_000]],
		// The one held at 24 s is not among them.
		["after the show that is running", true, [4_000, 14_000, 32_000]],
	])(
		"reads an open run whose listed state changed again: %s",
		async (_name, held, startedAt) => {
			const { service, show, list } = start();
			const listed = (state: string) =>
				list.mockResolvedValue({ ok: true, data: [makeRun({ id: A, state })] });
			const started = recordShows(show);
			listed("running");
			await wait(4_000);
			service.setView(1, open(A));
			// The list is read at 10 s, 20 s and 30 s.
			await wait(18_000);
			const third = deferred<ShowResult>();
			if (held) show.mockReturnValueOnce(third.promise);
			listed("halted");
			await wait(10_000);
			expect(show).toHaveBeenCalledTimes(held ? 3 : 4);
			third.resolve(shown(A));
			await settle();
			expect(started.map(([, at]) => at)).toEqual(startedAt);
		},
	);

	it("starts no show, and no turn read, while one of its kind is running", async () => {
		const firstShow = deferred<ShowResult>();
		const firstTurn = deferred<TurnResult>();
		const { service, show, turn, list, events } = start();
		show.mockReturnValueOnce(firstShow.promise);
		turn.mockReturnValueOnce(firstTurn.promise);
		service.setView(1, open(A));
		service.setView(2, open(B));
		const one = service.readTurn(A, "t-1", null);
		const two = service.readTurn(B, "t-2", "c9");
		await wait(30_000);
		const wanted = expect.any(Function);
		expect(show.mock.calls).toEqual([[A, wanted]]);
		expect(turn.mock.calls).toEqual([[A, "t-1", null, wanted]]);
		expect(list.mock.calls.length).toBeGreaterThan(1);

		firstShow.resolve(shown(A));
		firstTurn.resolve(page);
		await settle();
		expect(show.mock.calls.slice(0, 2)).toEqual([
			[A, wanted],
			[B, wanted],
		]);
		expect(turn.mock.calls).toEqual([
			[A, "t-1", null, wanted],
			[B, "t-2", "c9", wanted],
		]);
		await expect(one).resolves.toEqual({
			ok: true,
			entries: [],
			nextCursor: "c1",
		});
		await expect(two).resolves.toMatchObject({ ok: true });
		expect(events.map(([viewer, event]) => [viewer, event.runId])).toEqual([
			[1, A],
			[2, B],
			[1, A],
		]);
	});

	it("drops a queued show whose viewer moved on", async () => {
		const first = deferred<ShowResult>();
		const { service, show, events } = start();
		show.mockReturnValueOnce(first.promise);
		service.setView(1, open(A));
		service.setView(2, open(B));
		service.dropViewer(2);
		service.setView(1, open(null));
		first.resolve(shown(A));
		await wait(30_000);
		expect(show.mock.calls.map(([runId]) => runId)).toEqual([A]);
		expect(events).toEqual([]);
	});

	it("shares one read between two viewers of a run, and reads at once for a new one", async () => {
		const { service, show, events } = start();
		const started = recordShows(show);
		service.setView(1, open(A));
		await wait(4_000);
		service.setView(2, open(A));
		await wait(10_000);
		service.setView(2, { visible: false, runId: A });
		await settle();
		expect(started.map(([, at]) => at)).toEqual([0, 4_000, 14_000]);
		expect(events.map(([viewer]) => viewer)).toEqual([1, 1, 2, 1, 2]);
	});

	it("gives a viewer that joins a running show its event, without a second read", async () => {
		const first = deferred<ShowResult>();
		const { service, show, events } = start();
		show.mockReturnValueOnce(first.promise);
		service.setView(1, open(A));
		service.setView(2, open(A));
		service.setView(1, open(null));
		service.setView(1, open(A));
		first.resolve(shown(A));
		await settle();
		expect(show).toHaveBeenCalledTimes(1);
		expect(events.map(([viewer]) => viewer)).toEqual([1, 2]);
	});

	it("empty phases is a failed refresh", async () => {
		const { service, show, events } = start();
		show.mockResolvedValueOnce(shown(A, { phases: [] }));
		service.setView(1, open(A));
		await settle();
		expect(events).toEqual([
			[
				1,
				{
					runId: A,
					ok: false,
					failedAt: 0,
					message: "whisper's database is busy",
				},
			],
		]);
	});

	it("a failed show carries whisper's message and the schedule goes on", async () => {
		const { service, show, events } = start();
		show.mockResolvedValueOnce(failed("unknown run"));
		service.setView(1, open(A));
		await wait(10_000);
		expect(events.map(([, event]) => event)).toEqual([
			{ runId: A, ok: false, failedAt: 0, message: "unknown run" },
			expect.objectContaining({ ok: true, readAt: 10_000 }),
		]);
	});

	it("a detail that cannot be built is a failed refresh", async () => {
		const { service, events } = start({
			origins: () => Promise.reject(new Error("no terminals")),
		});
		service.setView(1, open(A));
		await settle();
		expect(events[0][1]).toMatchObject({
			ok: false,
			message: "no terminals",
		});
	});

	it("names history origins and strips paths", async () => {
		const { service, show, events } = start();
		const at = "2026-12-09T19:00:00.000Z";
		show.mockResolvedValueOnce(
			shown(A, {
				history: [
					{ kind: "halt", at },
					{
						kind: "judgement_resume",
						at,
						reason: "why",
						message: "go on",
						number: 1,
						origin: "my-session",
					},
				],
			}),
		);
		service.setView(1, open(A));
		await settle();
		const detail = detailOf(events[0][1]);
		expect(detail.history).toEqual([
			{
				kind: "halt",
				at,
				reason: null,
				message: null,
				number: null,
				originName: "another session",
			},
			{
				kind: "judgement_resume",
				at,
				reason: "why",
				message: "go on",
				number: 1,
				originName: "my-session",
			},
		]);
		expect(detail.run).toEqual(makeRow({ run: { id: A } }).run);
		const sent = JSON.stringify(events[0][1]);
		const run = makeRun({ id: A });
		for (const secret of [
			run.repoRoot,
			run.worktree,
			run.baseCommit,
			"mount-claude.log",
			"sessionLog",
		]) {
			expect(sent).not.toContain(secret);
		}
	});

	it("says why an agent has no peek", async () => {
		const { service, show, events } = start();
		const [agent] = makeShow(makeRun()).agents;
		show.mockResolvedValueOnce(
			shown(A, {
				agents: [
					{ ...agent, alive: false, sessionLog: null },
					{ ...agent, sessionLog: null },
					agent,
				],
			}),
		);
		service.setView(1, open(A));
		await settle();
		expect(detailOf(events[0][1]).agents.map((a) => a.peek)).toEqual([
			"ended",
			"no-log",
			"unavailable",
		]);
	});

	it("retryRun reads at once, only for a run that viewer has open", async () => {
		const { service, show } = start();
		const started = recordShows(show);
		service.setView(1, open(A));
		await wait(2_000);
		service.retryRun(2, A);
		service.retryRun(1, B);
		await wait(1_000);
		service.retryRun(1, A);
		await wait(10_000);
		expect(started).toEqual([
			[A, 0],
			[A, 3_000],
			[A, 13_000],
		]);
	});

	it("retryRun during a show reads again as soon as it ends", async () => {
		const first = deferred<ShowResult>();
		const { service, show } = start();
		show.mockReturnValueOnce(first.promise);
		service.setView(1, open(A));
		service.retryRun(1, A);
		expect(show).toHaveBeenCalledTimes(1);
		first.resolve(shown(A));
		await settle();
		expect(show).toHaveBeenCalledTimes(2);
	});

	it.each<[string, PluginRuntimeStatus]>([
		["the plugin is off", off],
		["whisper is too old", { ...healthy, version: "0.24.0" }],
	])("delivers and reads nothing once %s", async (_, status) => {
		const pendingShow = deferred<ShowResult>();
		const pendingTurn = deferred<TurnResult>();
		const { service, show, turn, events } = start();
		show.mockReturnValueOnce(pendingShow.promise);
		turn.mockReturnValueOnce(pendingTurn.promise);
		service.setView(1, open(A));
		const running = service.readTurn(A, "t-1", null);
		const queued = service.readTurn(A, "t-2", null);
		await settle();

		service.setPluginStatus(status);
		const late = service.readTurn(A, "t-3", null);
		pendingShow.resolve(shown(A));
		pendingTurn.resolve(page);
		await wait(60_000);
		service.retryRun(1, A);

		for (const result of [running, queued, late]) {
			await expect(result).resolves.toEqual({
				ok: false,
				message: "auto-runs can't be read right now",
			});
		}
		expect(events).toEqual([]);
		expect(show).toHaveBeenCalledTimes(1);
		expect(turn).toHaveBeenCalledTimes(1);

		service.setPluginStatus(healthy);
		await settle();
		expect(show).toHaveBeenCalledTimes(2);
		expect(events).toHaveLength(1);
	});

	it("stops showing when the list finds whisper too old", async () => {
		const { service, list, show } = makeAutoRunsService();
		const pending = deferred<ShowResult>();
		show.mockReturnValueOnce(pending.promise);
		const listener = vi.fn();
		service.onRunDetail(listener);
		list.mockResolvedValue({
			ok: false,
			reason: "too-old",
			message: "Auto-runs need a newer whisper",
		});
		service.setView(1, open(A));
		service.setPluginStatus(healthy);
		await settle();
		pending.resolve(shown(A));
		await wait(60_000);
		expect(show).toHaveBeenCalledTimes(1);
		expect(listener).not.toHaveBeenCalled();
		await expect(service.readTurn(A, "t-1", null)).resolves.toMatchObject({
			ok: false,
		});
	});

	it("stop ends the show schedule and reads no turn", async () => {
		const { service, show, turn, events } = start();
		service.setView(1, open(A));
		service.stop();
		await wait(60_000);
		await expect(service.readTurn(A, "t-1", null)).resolves.toMatchObject({
			ok: false,
		});
		expect(events).toEqual([]);
		expect(show).toHaveBeenCalledTimes(1);
		expect(turn).not.toHaveBeenCalled();
	});

	it("a throwing listener does not stop either schedule", async () => {
		const logged = vi.spyOn(console, "error").mockImplementation(() => {});
		const { service, list, show } = makeAutoRunsService();
		const boom = () => {
			throw new Error("window is gone");
		};
		service.onState(boom);
		service.onRunDetail(boom);
		const seen: AutoRunDetailEvent[] = [];
		service.onRunDetail((_, event) => seen.push(event));
		list.mockResolvedValueOnce(failed("no"));
		service.setPluginStatus(healthy);
		service.setView(1, open(A));
		await wait(30_000);
		expect(list.mock.calls.length).toBeGreaterThan(1);
		expect(show).toHaveBeenCalledTimes(4);
		expect(seen).toHaveLength(4);
		expect(service.getState().kind).toBe("ready");
		expect(logged).toHaveBeenCalled();
	});

	it("stops telling a listener that unsubscribed", async () => {
		const { service } = start();
		const listener = vi.fn();
		service.onRunDetail(listener)();
		service.setView(1, open(A));
		await settle();
		expect(listener).not.toHaveBeenCalled();
	});
});

describe("createAutoRunsService: turn reads", () => {
	it("retries a busy turn read once after a second", async () => {
		const pause = vi.fn(async (_ms: number) => {});
		const { service, turn } = start({ wait: pause });

		turn.mockResolvedValue(failed(BUSY));
		await expect(service.readTurn(A, "t-1", null)).resolves.toEqual({
			ok: false,
			message: BUSY,
		});
		expect(turn).toHaveBeenCalledTimes(2);
		expect(pause.mock.calls).toEqual([[1_000]]);

		turn.mockReset();
		turn.mockResolvedValueOnce(failed(BUSY)).mockResolvedValue(page);
		await expect(service.readTurn(A, "t-1", null)).resolves.toMatchObject({
			ok: true,
		});
		expect(turn).toHaveBeenCalledTimes(2);

		turn.mockReset();
		turn.mockResolvedValue(failed("unknown id"));
		await expect(service.readTurn(A, "t-1", null)).resolves.toEqual({
			ok: false,
			message: "unknown id",
		});
		expect(turn).toHaveBeenCalledTimes(1);
	});

	it("waits a real second when no wait is given", async () => {
		const { service, turn } = start({ wait: undefined });
		turn.mockResolvedValueOnce(failed(BUSY));
		const result = service.readTurn(A, "t-1", null);
		await wait(999);
		expect(turn).toHaveBeenCalledTimes(1);
		await wait(1);
		expect(turn).toHaveBeenCalledTimes(2);
		await expect(result).resolves.toMatchObject({ ok: true });
	});

	it("does not retry once the plugin has gone", async () => {
		const pause = deferred<void>();
		const { service, turn } = start({ wait: () => pause.promise });
		turn.mockResolvedValue(failed(BUSY));
		const result = service.readTurn(A, "t-1", null);
		await settle();
		service.setPluginStatus(off);
		pause.resolve();
		await expect(result).resolves.toMatchObject({ ok: false });
		expect(turn).toHaveBeenCalledTimes(1);
	});

	it("a read that throws does not block the next one", async () => {
		const { service, turn } = start();
		turn.mockRejectedValueOnce(new Error("spawn failed"));
		const first = service.readTurn(A, "t-1", null);
		const second = service.readTurn(A, "t-2", null);
		await expect(first).resolves.toEqual({
			ok: false,
			message: "spawn failed",
		});
		await expect(second).resolves.toMatchObject({ ok: true });
	});
});

describe("createAutoRunsService: jumpTarget", () => {
	const run = makeRun({
		supervisor: { origin: "phingoo:t1", since: "2026-12-09T19:12:00.000Z" },
		startedBy: { origin: "phingoo:t2" },
	});
	const terminal = (id: string) => ({
		id,
		workspaceId: "ws-1",
		worktreeId: "wt-1",
	});
	const target = (terminalSessionId: string): AutoRunJump => ({
		kind: "terminal",
		workspaceId: "ws-1",
		worktreeId: "wt-1",
		terminalSessionId,
	});

	it("jumpTarget uses the terminals of the moment", async () => {
		let liveTerminals = [terminal("t1"), terminal("t2")];
		const { service, list } = makeAutoRunsService({
			origins: async () =>
				createOrigins({
					liveTerminals,
					agentOf: () => null,
					closedTerminalWorkspace: () => null,
					workspaceName: () => null,
				}),
		});
		list.mockResolvedValue({ ok: true, data: [run] });
		await expect(service.jumpTarget(run.id)).resolves.toBeNull();
		service.setPluginStatus(healthy);
		await settle();
		await expect(service.jumpTarget(run.id)).resolves.toEqual(target("t1"));

		liveTerminals = [terminal("t2")];
		await expect(service.jumpTarget(run.id)).resolves.toEqual(target("t2"));

		liveTerminals = [];
		await expect(service.jumpTarget(run.id)).resolves.toEqual({
			kind: "workspace",
			workspaceId: "ws-1",
		});
		await expect(service.jumpTarget(B)).resolves.toBeNull();
	});

	it("uses the workspace the run was matched to at the last reading", async () => {
		const { service, buildRows } = makeAutoRunsService();
		buildRows.mockResolvedValueOnce([makeRow({ run, workspace: null })]);
		service.setPluginStatus(healthy);
		await settle();
		await expect(service.jumpTarget(run.id)).resolves.toBeNull();
		await wait(30_000);
		await expect(service.jumpTarget(run.id)).resolves.toEqual({
			kind: "workspace",
			workspaceId: "ws-1",
		});
	});
});
