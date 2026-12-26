import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	AutoRunDetailEvent,
	AutoRunPeekEvent,
} from "../../../../shared/contracts/auto-runs";
import type { AutoRunShow } from "../../../../shared/models/auto-run";
import type { PluginRuntimeStatus } from "../../../../shared/models/ecosystem-plugin";
import type { AutoRunRead } from "../../../../services/plugins/whisper/auto-runs/auto-run-cli";
import {
	followSessionLog,
	resolveSessionLog,
} from "../../../../services/plugins/whisper/auto-runs/session-log-follower";
import { makeRun, makeShow } from "../helpers/make-auto-run-json";
import { makeAutoRunsService } from "../helpers/make-auto-runs-service";

type ShowResult = AutoRunRead<AutoRunShow>;
type Follow = typeof followSessionLog;
type Over = NonNullable<Parameters<typeof makeAutoRunsService>[0]>;
type AgentOver = Partial<AutoRunShow["agents"][number]>;

const A = "ar_20261209170705_aaaaaaaa";
const B = "ar_20261209170705_bbbbbbbb";

const healthy: PluginRuntimeStatus = {
	state: "on-healthy",
	version: "0.25.0",
	limited: false,
};
const off: PluginRuntimeStatus = { state: "installed-off", version: "0.25.0" };
const open = (runId: string | null) => ({ visible: true, runId });

let base: string;
let root: string;
/** What `show` says of each agent's log; a test changes it between shows. */
let logs: { claude: AgentOver; codex: AgentOver };
let restarts: number;
const services: { stop(): void }[] = [];

const logOf = (name: string) => join(root, `${name}.log`);

beforeEach(() => {
	base = mkdtempSync(join(tmpdir(), "pk-"));
	root = join(base, "root");
	mkdirSync(root);
	mkdirSync(join(base, "outside"));
	writeFileSync(join(base, "outside", "secret.log"), "SECRET");
	writeFileSync(logOf("claude"), "claude says");
	writeFileSync(logOf("codex"), "codex says");
	logs = {
		claude: { sessionLog: logOf("claude") },
		codex: { sessionLog: logOf("codex") },
	};
	restarts = 0;
});

afterEach(() => {
	for (const service of services.splice(0)) service.stop();
	rmSync(base, { recursive: true, force: true });
});

function shown(runId: string): ShowResult {
	const show = makeShow(makeRun({ id: runId, restarts }));
	return {
		ok: true,
		data: {
			...show,
			agents: show.agents.map((agent) => ({
				...agent,
				...logs[agent.agent as keyof typeof logs],
			})),
		},
	};
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

const pause = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));
const until = (check: () => void) =>
	vi.waitFor(check, { timeout: 2_000, interval: 5 });

function fakeFollow() {
	const followers: (Parameters<Follow>[0] & {
		stop: ReturnType<typeof vi.fn>;
	})[] = [];
	const follow = vi.fn<Follow>((options) => {
		const stop = vi.fn();
		followers.push({ ...options, stop });
		return { stop };
	});
	const reading = () => followers.filter((f) => f.stop.mock.calls.length === 0);
	return { follow, followers, reading };
}

function start(over: Over = {}) {
	const made = makeAutoRunsService({
		stateRoot: root,
		resolveLog: resolveSessionLog,
		...over,
	});
	services.push(made.service);
	made.show.mockImplementation(async (runId) => shown(runId));
	const details: AutoRunDetailEvent[] = [];
	const peeks: [number, AutoRunPeekEvent][] = [];
	made.service.onRunDetail((_viewerId, event) => details.push(event));
	made.service.onPeek((viewerId, event) => peeks.push([viewerId, event]));
	made.service.setPluginStatus(healthy);
	const statuses = () => {
		const event = details.at(-1);
		if (!event?.ok) throw new Error("no detail");
		return event.detail.agents.map((agent) => agent.peek);
	};
	/** Reads the run again for viewer 1 and waits for the answer. */
	const reread = async () => {
		const before = details.length;
		made.service.retryRun(1, A);
		await until(() => expect(details.length).toBeGreaterThan(before));
	};
	const opened = async () => {
		made.service.setView(1, open(A));
		await until(() => expect(details.length).toBeGreaterThan(0));
	};
	return { ...made, details, peeks, statuses, reread, opened };
}

const summary = ([viewer, event]: [number, AutoRunPeekEvent]) =>
	"bytes" in event
		? `${viewer} ${event.agent} ${event.kind}:${Buffer.from(event.bytes)}`
		: `${viewer} ${event.agent} ${event.kind}`;

describe("createAutoRunsService: the session peek", () => {
	it("peek status per agent", async () => {
		const { follow } = fakeFollow();
		const { opened, reread, statuses } = start({ follow });
		logs = {
			claude: { alive: false, sessionLog: logOf("claude") },
			codex: { sessionLog: null },
		};
		await opened();
		expect(statuses()).toEqual(["ended", "no-log"]);
		expect(follow).not.toHaveBeenCalled();

		logs = {
			claude: { sessionLog: logOf("claude") },
			codex: { sessionLog: join(base, "outside", "secret.log") },
		};
		await reread();
		expect(statuses()).toEqual(["attached", "unavailable"]);
		expect(follow.mock.calls.map(([o]) => [o.sessionLog, o.stateRoot])).toEqual(
			[[logOf("claude"), root]],
		);
	});

	it("a log outside the root, or through a link out of it, is never opened", async () => {
		const { follow } = fakeFollow();
		const { opened, statuses } = start({ follow });
		symlinkSync(join(base, "outside", "secret.log"), join(root, "link.log"));
		logs = {
			claude: { sessionLog: join(root, "link.log") },
			codex: { sessionLog: join(root, "missing.log") },
		};
		await opened();
		expect(statuses()).toEqual(["unavailable", "unavailable"]);
		expect(follow).not.toHaveBeenCalled();
	});

	it("sends each agent's bytes to the viewers of that run", async () => {
		const { service, opened, peeks } = start({
			follow: followSessionLog,
			now: () => 77,
		});
		service.setView(2, open(null));
		await opened();
		await until(() => expect(peeks).toHaveLength(2));
		expect(peeks.map(summary).sort()).toEqual([
			"1 claude reset:claude says",
			"1 codex reset:codex says",
		]);
		expect(peeks[0][1]).toMatchObject({ runId: A, at: 77 });
		appendFileSync(logOf("claude"), " more");
		await until(() => expect(peeks).toHaveLength(3));
		expect(summary(peeks[2])).toBe("1 claude append: more");
	});

	it("a viewer that joins a followed run gets a reset before anything else", async () => {
		const { service, opened, peeks } = start({ follow: followSessionLog });
		await opened();
		await until(() => expect(peeks).toHaveLength(2));
		appendFileSync(logOf("claude"), " more");
		service.setView(2, open(A));
		await until(() =>
			expect(peeks.map(summary)).toContain("2 claude reset:claude says more"),
		);
		const ofNewViewer = peeks
			.filter(([viewer, e]) => viewer === 2 && e.agent === "claude")
			.map(summary);
		expect(ofNewViewer).toEqual(["2 claude reset:claude says more"]);
		expect(peeks.map(summary)).toContain("1 claude reset:claude says more");
	});

	it("shares one follower per agent, and starts it over for a viewer that joins", async () => {
		const { follow, followers, reading } = fakeFollow();
		const { service, opened } = start({ follow });
		await opened();
		await until(() => expect(followers).toHaveLength(2));
		service.setView(2, open(A));
		expect(followers).toHaveLength(4);
		expect(reading()).toEqual(followers.slice(2));
		service.setView(2, { visible: false, runId: A });
		service.dropViewer(2);
		await pause();
		expect(reading()).toEqual(followers.slice(2));
		expect(followers).toHaveLength(4);
	});

	it("attaches when a later show gives a path", async () => {
		logs.claude = { sessionLog: null };
		logs.codex = { alive: false };
		const { opened, reread, peeks, statuses } = start({
			follow: followSessionLog,
		});
		await opened();
		expect(statuses()).toEqual(["no-log", "ended"]);
		logs.claude = { sessionLog: logOf("claude") };
		await reread();
		await until(() => expect(peeks).toHaveLength(1));
		await reread();
		await pause();
		expect(peeks.map(summary)).toEqual(["1 claude reset:claude says"]);
	});

	it("keeps one follower across refreshes", async () => {
		const { follow, reading } = fakeFollow();
		const { opened, reread } = start({ follow });
		await opened();
		await reread();
		await reread();
		expect(follow).toHaveBeenCalledTimes(2);
		expect(reading()).toHaveLength(2);
	});

	it("follows the new path when a show names another, and stops when the agent ends", async () => {
		const { follow, followers, reading } = fakeFollow();
		const { opened, reread } = start({ follow });
		await opened();
		logs.claude = { sessionLog: logOf("codex") };
		await reread();
		expect(followers.map((f) => f.sessionLog)).toEqual([
			logOf("claude"),
			logOf("codex"),
			logOf("codex"),
		]);
		expect(followers[0].stop).toHaveBeenCalled();
		logs = { claude: { alive: false }, codex: { alive: false } };
		await reread();
		expect(reading()).toEqual([]);
	});

	it("keeps following through a failed show", async () => {
		const { follow, reading } = fakeFollow();
		const { show, opened, reread } = start({ follow });
		await opened();
		show.mockResolvedValueOnce({ ok: false, reason: "failed", message: "no" });
		await reread();
		expect(reading()).toHaveLength(2);
	});

	it("a lost log makes the pane unavailable, and a later show with a good log attaches again", async () => {
		const { opened, reread, peeks, statuses } = start({
			follow: followSessionLog,
		});
		logs.codex = { alive: false };
		await opened();
		await until(() => expect(peeks).toHaveLength(1));
		unlinkSync(logOf("claude"));
		symlinkSync(join(base, "outside", "secret.log"), logOf("claude"));
		await until(() => expect(peeks).toHaveLength(2));
		expect(peeks[1]).toEqual([
			1,
			{ runId: A, agent: "claude", kind: "unavailable" },
		]);
		await reread();
		expect(statuses()).toEqual(["unavailable", "ended"]);

		unlinkSync(logOf("claude"));
		writeFileSync(logOf("claude"), "back");
		await reread();
		expect(statuses()).toEqual(["attached", "ended"]);
		await until(() => expect(peeks).toHaveLength(3));
		expect(summary(peeks[2])).toBe("1 claude reset:back");
	});

	it("an agent whose session ends closes its peek, and one that comes back is attached again", async () => {
		const { opened, reread, peeks } = start({ follow: followSessionLog });
		logs.codex = { alive: false };
		await opened();
		await until(() => expect(peeks).toHaveLength(1));
		logs.claude = { alive: false };
		await reread();
		await reread();
		expect(peeks.map(summary)).toEqual([
			"1 claude reset:claude says",
			"1 claude closed",
		]);
		logs.claude = { sessionLog: logOf("claude") };
		await reread();
		await until(() => expect(peeks).toHaveLength(3));
		expect(summary(peeks[2])).toBe("1 claude reset:claude says");
	});

	it("a run restarted between two shows closes its peeks and attaches them again", async () => {
		const { follow, followers, reading } = fakeFollow();
		const { show, opened, reread, peeks } = start({ follow });
		await opened();
		restarts = 1;
		show.mockResolvedValueOnce({ ok: false, reason: "failed", message: "no" });
		await reread();
		expect(peeks).toEqual([]);
		await reread();
		expect(peeks.map(summary)).toEqual(["1 claude closed", "1 codex closed"]);
		expect(followers).toHaveLength(4);
		expect(reading()).toEqual(followers.slice(2));
		followers[2].onBytes("reset", Buffer.from("new"));
		expect(summary(peeks[2])).toBe("1 claude reset:new");

		await reread();
		expect(followers).toHaveLength(4);
		expect(peeks).toHaveLength(3);
	});

	it("a run opened again after a restart closes nothing", async () => {
		const { follow, followers } = fakeFollow();
		const { service, opened, reread, peeks } = start({ follow });
		await opened();
		service.setView(1, open(null));
		restarts = 1;
		service.setView(1, open(A));
		await reread();
		expect(followers).toHaveLength(4);
		expect(peeks).toEqual([]);
	});

	it.each([
		["the view closes", (s: Stopper) => s.setView(1, open(null))],
		["another run opens", (s: Stopper) => s.setView(1, open(B))],
		["the viewer is dropped", (s: Stopper) => s.dropViewer(1)],
		["the plugin is off", (s: Stopper) => s.setPluginStatus(off)],
		[
			"whisper is too old",
			(s: Stopper) => s.setPluginStatus({ ...healthy, version: "0.23.0" }),
		],
		["the service stops", (s: Stopper) => s.stop()],
	])(
		"stops reading on close, on another run and when the plugin leaves healthy: %s",
		async (_name, leave) => {
			const { follow, followers } = fakeFollow();
			const { service, opened, peeks } = start({ follow });
			await opened();
			const first = followers.slice(0, 2);
			leave(service);
			for (const follower of first) expect(follower.stop).toHaveBeenCalled();
			// Whatever a stopped follower still says is not passed on.
			first[0].onBytes("append", new Uint8Array([1]));
			first[1].onLost();
			expect(peeks).toEqual([]);
		},
	);

	it.each([
		["the view closes", (s: Stopper) => s.setView(1, open(null))],
		["the viewer is dropped", (s: Stopper) => s.dropViewer(1)],
		["the plugin is off", (s: Stopper) => s.setPluginStatus(off)],
		["the service stops", (s: Stopper) => s.stop()],
	])(
		"starts no follower when a show or a path check is in flight: %s",
		async (_name, leave) => {
			for (const held of ["show", "check"]) {
				const gate = deferred<void>();
				let asked = false;
				const { follow } = fakeFollow();
				const { service, show } = start({
					follow,
					resolveLog: async (path, stateRoot) => {
						if (held === "check") {
							asked = true;
							await gate.promise;
						}
						return resolveSessionLog(path, stateRoot);
					},
				});
				show.mockImplementation(async (runId) => {
					if (held === "show") {
						asked = true;
						await gate.promise;
					}
					return shown(runId);
				});
				service.setView(1, open(A));
				await until(() => expect(asked).toBe(true));
				leave(service);
				gate.resolve();
				await pause();
				expect(follow).not.toHaveBeenCalled();
			}
		},
	);
});

type Stopper = ReturnType<typeof makeAutoRunsService>["service"];
