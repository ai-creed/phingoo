import type { execFile } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AutoRunRow } from "../../../../shared/contracts/auto-runs";
import type { AutoRun } from "../../../../shared/models/auto-run";
import type {
	PluginRuntimeStatus,
	ProbeResult,
} from "../../../../shared/models/ecosystem-plugin";
import { createCapabilityProbeService } from "../../../../services/plugins/capability-probe-service";
import {
	createPluginRegistry,
	type EcosystemPlugin,
	type PluginContext,
} from "../../../../services/plugins/plugin-registry";
import {
	type AutoRunRead,
	createAutoRunCli,
} from "../../../../services/plugins/whisper/auto-runs/auto-run-cli";
import { makeRow, makeRun } from "../helpers/make-auto-run-json";
import { makeAutoRunsService } from "../helpers/make-auto-runs-service";

type ListResult = AutoRunRead<AutoRun[]>;

const healthy = (version = "0.25.0", limited = false): PluginRuntimeStatus => ({
	state: "on-healthy",
	version,
	limited,
});

const listed = (...runs: AutoRun[]): ListResult => ({ ok: true, data: runs });
const tooOld: ListResult = {
	ok: false,
	reason: "too-old",
	message: "Auto-runs need a newer whisper",
};
const broken: ListResult = {
	ok: false,
	reason: "failed",
	message: "whisper exited with code 1",
};

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason: Error) => void;
	const promise = new Promise<T>((...settle) => {
		[resolve, reject] = settle;
	});
	return { promise, resolve, reject };
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const settle = () => wait(0);

const rows = (state: { kind: string }): AutoRunRow[] => {
	expect(state.kind).toBe("ready");
	return (state as unknown as { runs: AutoRunRow[] }).runs;
};

const halted = makeRun({ state: "halted", reason: "escalated" });
const provisional = makeRun({
	state: "running",
	phase: null,
	round: null,
	turn: null,
	quiet: null,
});

beforeEach(() => {
	vi.useFakeTimers({ now: 0 });
});

afterEach(() => {
	vi.useRealTimers();
});

describe("createAutoRunsService", () => {
	it.each<PluginRuntimeStatus>([
		{ state: "not-installed" },
		{ state: "installed-off", version: "0.25.0" },
		{ state: "degraded", reason: "no env" },
		{ state: "incompatible", found: "0.1.0", required: "0.25.0" },
		{ state: "unsupported", reason: "not on Windows" },
	])(
		"reads nothing unless the plugin is on-healthy: $state",
		async (status) => {
			const { service, list } = makeAutoRunsService();
			service.setPluginStatus(status);
			service.refresh();
			service.setView(1, { visible: true, runId: null });
			await wait(60_000);
			expect(list).not.toHaveBeenCalled();
			expect(service.getState()).toEqual({ kind: "plugin", status });
		},
	);

	it("is loading until the first plugin status and the first read", async () => {
		const pending = deferred<ListResult>();
		const { service, list } = makeAutoRunsService();
		list.mockReturnValueOnce(pending.promise);
		const seen: string[] = [];
		service.onState((state) => seen.push(state.kind));
		await wait(60_000);
		expect(service.getState()).toEqual({ kind: "loading" });
		expect(list).not.toHaveBeenCalled();

		service.setPluginStatus(healthy());
		expect(service.getState()).toEqual({ kind: "loading" });
		await wait(5_000);
		pending.resolve(listed(makeRun()));
		await settle();
		expect(service.getState()).toEqual({
			kind: "ready",
			runs: [makeRow()],
			readAt: 65_000,
			shownRoot: null,
		});
		expect(seen).toEqual(["ready"]);
	});

	it("reads every 30 s, and every 10 s while a runs view is visible", async () => {
		const { service, list } = makeAutoRunsService();
		const startedAt: number[] = [];
		list.mockImplementation(async () => {
			startedAt.push(Date.now());
			return listed(makeRun());
		});
		service.setPluginStatus(healthy());
		service.setView(2, { visible: false, runId: null });
		await wait(75_000);
		service.setView(1, { visible: true, runId: null });
		await wait(20_000);
		service.dropViewer(1);
		await wait(40_000);
		expect(startedAt).toEqual([
			0, 30_000, 60_000, 75_000, 85_000, 95_000, 125_000,
		]);
	});

	it("keeps the short interval while any one viewer is visible", async () => {
		const { service, list } = makeAutoRunsService();
		service.setPluginStatus(healthy());
		service.setView(1, { visible: true, runId: null });
		service.setView(2, { visible: true, runId: null });
		service.setView(1, { visible: false, runId: null });
		await wait(20_000);
		expect(list).toHaveBeenCalledTimes(3);
	});

	it("starts no list while one is running", async () => {
		const pending = deferred<ListResult>();
		const { service, list } = makeAutoRunsService();
		list.mockReturnValueOnce(pending.promise);
		service.setPluginStatus(healthy());
		await wait(90_000);
		service.refresh();
		service.refresh();
		service.setView(1, { visible: true, runId: null });
		expect(list).toHaveBeenCalledTimes(1);
		pending.resolve(listed());
		await settle();
		expect(list).toHaveBeenCalledTimes(2);
	});

	it("refresh reads at once and restarts the interval", async () => {
		const { service, list } = makeAutoRunsService();
		service.setPluginStatus(healthy());
		await wait(5_000);
		service.refresh();
		expect(list).toHaveBeenCalledTimes(2);
		await wait(29_000);
		expect(list).toHaveBeenCalledTimes(2);
		await wait(1_000);
		expect(list).toHaveBeenCalledTimes(3);
	});

	it("0.24.0 runs no command and reports too-old", async () => {
		const { service, list } = makeAutoRunsService();
		service.setPluginStatus(healthy("0.24.0"));
		service.refresh();
		service.pluginProbed();
		service.setPluginStatus(healthy("0.24.0"));
		await wait(60_000);
		expect(list).not.toHaveBeenCalled();
		expect(service.getState()).toEqual({ kind: "too-old", version: "0.24.0" });
	});

	it("too-old by output stops reads until whisper is probed again", async () => {
		const { service, list } = makeAutoRunsService();
		list.mockResolvedValueOnce(tooOld);
		service.setPluginStatus(healthy());
		await settle();
		const state = { kind: "too-old", version: "0.25.0" };
		expect(service.getState()).toEqual(state);

		await wait(120_000);
		for (const limited of [true, false, true, false, true]) {
			service.setPluginStatus(healthy("0.25.0", limited));
		}
		service.refresh();
		await settle();
		expect(list).toHaveBeenCalledTimes(1);

		const pending = deferred<ListResult>();
		list.mockReturnValueOnce(pending.promise);
		service.pluginProbed();
		service.setPluginStatus(healthy());
		expect(list).toHaveBeenCalledTimes(2);
		expect(service.getState()).toEqual(state);
		pending.resolve(listed(makeRun()));
		await settle();
		expect(rows(service.getState())).toHaveLength(1);
	});

	it("with the real registry only a fresh probe reads again", async () => {
		const { service, list } = makeAutoRunsService();
		list.mockResolvedValue(tooOld);
		const probes = createCapabilityProbeService();
		const installed: ProbeResult = {
			kind: "installed",
			version: "0.25.0",
			installPath: "/x",
			protocolVersion: "1",
		};
		const contexts = new Map<string, PluginContext>();
		const driver = (
			id: EcosystemPlugin["id"],
			rawProbe: () => Promise<ProbeResult>,
		): EcosystemPlugin => ({
			id,
			capabilities: [],
			probe: () => probes.probePlugin(id, rawProbe),
			start: async (ctx) => {
				contexts.set(id, ctx);
			},
			stop: async () => {},
		});
		const registry = createPluginRegistry(
			[
				driver("whisper", async () => {
					try {
						return installed;
					} finally {
						service.pluginProbed();
					}
				}),
				driver("cortex", async () => installed),
			],
			{
				get: () => ({ enabled: true, installPath: null }),
				onChange: () => () => {},
			},
		);
		const feed = () => {
			const whisper = registry.snapshots().find((s) => s.id === "whisper");
			if (whisper) service.setPluginStatus(whisper.status);
		};
		void registry.boot();
		await registry.idle();
		feed();
		registry.onSnapshots(feed);
		await settle();
		expect(list).toHaveBeenCalledTimes(1);

		contexts.get("cortex")?.reportLimited(true);
		contexts.get("whisper")?.reportLimited(true);
		await registry.reprobe();
		await settle();
		expect(list).toHaveBeenCalledTimes(1);

		probes.invalidate();
		await registry.reprobe();
		await settle();
		expect(list).toHaveBeenCalledTimes(2);
	});

	it("every other failure is read-failed and is retried on schedule", async () => {
		const { service, list } = makeAutoRunsService();
		list.mockResolvedValueOnce(broken);
		service.setPluginStatus(healthy());
		await settle();
		expect(service.getState()).toEqual({
			kind: "error",
			message: "whisper exited with code 1",
			failedAt: 0,
			sidebarRuns: [],
		});
		await wait(30_000);
		expect(list).toHaveBeenCalledTimes(2);
		expect(service.getState().kind).toBe("ready");
	});

	it("keeps the previous reading for two provisional readings and believes the third", async () => {
		const { service, list } = makeAutoRunsService();
		list
			.mockResolvedValueOnce(listed(halted))
			.mockResolvedValue(listed(provisional));
		service.setPluginStatus(healthy());
		const seen: AutoRunRow[] = [];
		for (let reading = 0; reading < 4; reading++) {
			await settle();
			seen.push(rows(service.getState())[0]);
			await wait(30_000);
		}
		const kept = makeRow({ run: halted });
		expect(seen).toEqual([kept, kept, kept, makeRow({ run: provisional })]);
	});

	it("counts provisional readings in a row only", async () => {
		const { service, list } = makeAutoRunsService();
		for (const run of [
			halted,
			provisional,
			provisional,
			halted,
			provisional,
			provisional,
		]) {
			list.mockResolvedValueOnce(listed(run));
		}
		service.setPluginStatus(healthy());
		await wait(150_000);
		expect(list).toHaveBeenCalledTimes(6);
		expect(rows(service.getState())).toEqual([makeRow({ run: halted })]);
	});

	it.each([
		["before", 10_000],
		["after", 40_000],
	])(
		"keeps no reading once its rows and the next list failed (the rows %s the list)",
		async (_name, failsAfter) => {
			const { service, list, buildRows } = makeAutoRunsService();
			buildRows.mockImplementationOnce(async () => {
				await new Promise((resolve) => setTimeout(resolve, failsAfter));
				throw new Error("git failed");
			});
			list
				.mockResolvedValueOnce(listed(halted))
				.mockResolvedValueOnce(broken)
				.mockResolvedValue(listed(provisional));
			service.setPluginStatus(healthy());
			await wait(60_000);
			expect(rows(service.getState())).toEqual([makeRow({ run: provisional })]);
		},
	);

	it("shows a run first seen without a phase as given", async () => {
		const { service, list } = makeAutoRunsService();
		list.mockResolvedValue(listed(provisional));
		service.setPluginStatus(healthy());
		await settle();
		expect(rows(service.getState())).toEqual([makeRow({ run: provisional })]);
	});

	it("drops a run that is no longer listed", async () => {
		const { service, list } = makeAutoRunsService();
		list
			.mockResolvedValueOnce(listed(halted))
			.mockResolvedValueOnce(listed())
			.mockResolvedValue(listed(provisional));
		service.setPluginStatus(healthy());
		await wait(30_000);
		expect(rows(service.getState())).toEqual([]);
		await wait(30_000);
		expect(rows(service.getState())).toEqual([makeRow({ run: provisional })]);
	});

	it("sidebar runs survive one failed read and are gone after the second", async () => {
		const { service, list } = makeAutoRunsService();
		for (const result of [
			listed(makeRun()),
			broken,
			listed(makeRun()),
			broken,
			broken,
		]) {
			list.mockResolvedValueOnce(result);
		}
		const marks: number[] = [];
		service.onState((state) => {
			if (state.kind === "error") marks.push(state.sidebarRuns.length);
		});
		service.setPluginStatus(healthy());
		await wait(120_000);
		expect(marks).toEqual([1, 1, 0]);
	});

	it("leaving healthy clears the runs", async () => {
		const { service, list } = makeAutoRunsService();
		service.setPluginStatus(healthy());
		await settle();
		const pending = deferred<ListResult>();
		list.mockReturnValueOnce(pending.promise);
		service.refresh();

		const off: PluginRuntimeStatus = {
			state: "installed-off",
			version: "0.25.0",
		};
		service.setPluginStatus(off);
		expect(service.getState()).toEqual({ kind: "plugin", status: off });
		service.setPluginStatus(healthy());
		expect(service.getState()).toEqual({ kind: "loading" });
		expect(list).toHaveBeenCalledTimes(2);

		const next = deferred<ListResult>();
		list.mockReturnValueOnce(next.promise);
		pending.resolve(listed(halted));
		await settle();
		expect(service.getState()).toEqual({ kind: "loading" });
		expect(list).toHaveBeenCalledTimes(3);
		next.resolve(listed(provisional));
		await settle();
		expect(rows(service.getState())).toEqual([makeRow({ run: provisional })]);
	});

	it.each([
		["stays off", false, []],
		["reads again once it is back", true, ["list", "show"]],
	])(
		"a plugin that goes off while whisper is looked up runs no command, and %s",
		async (_name, comesBack, expected) => {
			const lookups: (() => void)[] = [];
			const commands: string[] = [];
			const execFileImpl = (
				_command: string,
				args: string[],
				_options: object,
				done: (error: Error) => void,
			) => {
				commands.push(args[1]);
				done(new Error("exit 1"));
			};
			const audit = { append: vi.fn() };
			const { service } = makeAutoRunsService({
				cli: createAutoRunCli({
					getBinary: () =>
						new Promise((resolve) =>
							lookups.push(() =>
								resolve({ command: "/bin/whisper", prefixArgs: [] }),
							),
						),
					stateRoot: "/root",
					audit,
					execFileImpl: execFileImpl as unknown as typeof execFile,
				}),
			});
			const found = async () => {
				for (const answer of lookups.splice(0)) answer();
				await settle();
			};
			service.setView(1, { visible: true, runId: "ar_1" });
			service.setPluginStatus(healthy());
			void service.readTurn("ar_1", "t-1", null);
			await settle();
			expect(lookups).toHaveLength(3);

			service.setPluginStatus({ state: "installed-off", version: "0.25.0" });
			if (comesBack) service.setPluginStatus(healthy());
			await found();
			expect(commands).toEqual([]);
			expect(audit.append).not.toHaveBeenCalled();

			await found();
			expect(commands.sort()).toEqual(expected);
		},
	);

	it("a repeated healthy status does nothing while runs are read, and a new version is checked again", async () => {
		const { service, list } = makeAutoRunsService();
		service.setPluginStatus(healthy());
		await settle();
		const ready = service.getState();
		const listener = vi.fn();
		service.onState(listener);
		service.setPluginStatus(healthy());
		service.pluginProbed();
		service.setPluginStatus(healthy("0.25.0", true));
		await settle();
		expect(list).toHaveBeenCalledTimes(1);
		expect(listener).not.toHaveBeenCalled();
		expect(service.getState()).toBe(ready);

		service.setPluginStatus(healthy("0.24.0"));
		expect(service.getState()).toEqual({ kind: "too-old", version: "0.24.0" });
		await wait(60_000);
		expect(list).toHaveBeenCalledTimes(1);
		service.setPluginStatus(healthy("0.25.0"));
		expect(list).toHaveBeenCalledTimes(2);
	});

	it("workspacesChanged rebuilds rows without a command", async () => {
		const { service, list, buildRows } = makeAutoRunsService();
		service.workspacesChanged();
		service.setPluginStatus(healthy());
		await wait(5_000);
		buildRows.mockResolvedValueOnce([makeRow({ repoName: "renamed" })]);
		service.workspacesChanged();
		await settle();
		expect(service.getState()).toEqual({
			kind: "ready",
			runs: [makeRow({ repoName: "renamed" })],
			readAt: 0,
			shownRoot: null,
		});
		expect(list).toHaveBeenCalledTimes(1);
		expect(buildRows).toHaveBeenCalledTimes(2);
	});

	it("workspacesChanged does not bring rows back after a failed read", async () => {
		const { service, list } = makeAutoRunsService();
		list.mockResolvedValueOnce(listed(makeRun())).mockResolvedValue(broken);
		service.setPluginStatus(healthy());
		await wait(30_000);
		service.workspacesChanged();
		await settle();
		expect(service.getState().kind).toBe("error");
	});

	it("an older row build never replaces a newer one", async () => {
		const { service, buildRows } = makeAutoRunsService();
		service.setPluginStatus(healthy());
		await settle();
		const slow = deferred<AutoRunRow[]>();
		buildRows.mockReturnValueOnce(slow.promise);
		service.workspacesChanged();
		buildRows.mockResolvedValueOnce([makeRow({ repoName: "newer" })]);
		await wait(30_000);
		slow.resolve([makeRow({ repoName: "older" })]);
		await settle();
		expect(rows(service.getState())[0].repoName).toBe("newer");
	});

	it("a row build that settles after a failed read is dropped", async () => {
		const slow = deferred<AutoRunRow[]>();
		const { service, list, buildRows } = makeAutoRunsService();
		buildRows.mockReturnValueOnce(slow.promise);
		list.mockResolvedValueOnce(listed(makeRun())).mockResolvedValue(broken);
		service.setPluginStatus(healthy());
		await wait(30_000);
		slow.resolve([makeRow()]);
		await settle();
		expect(service.getState().kind).toBe("error");
	});

	it("a failed row build is a failed read and does not stop the polling", async () => {
		const { service, list, buildRows } = makeAutoRunsService();
		buildRows.mockRejectedValueOnce(new Error("git failed"));
		service.setPluginStatus(healthy());
		await settle();
		expect(service.getState()).toMatchObject({
			kind: "error",
			message: "git failed",
		});
		await wait(30_000);
		expect(list).toHaveBeenCalledTimes(2);
		expect(service.getState().kind).toBe("ready");
	});

	it("a failed row build counts like a failed read until rows are shown again", async () => {
		const { service, list, buildRows } = makeAutoRunsService();
		const built = [makeRow()];
		const gone = new Error("git failed");
		buildRows
			.mockResolvedValueOnce(built)
			.mockRejectedValueOnce(gone)
			.mockRejectedValueOnce(gone)
			.mockResolvedValueOnce(built)
			.mockRejectedValueOnce(gone);
		const shown: unknown[] = [];
		service.onState((state) =>
			shown.push(
				state.kind === "error" ? state.sidebarRuns.length : state.kind,
			),
		);
		service.setPluginStatus(healthy());
		await wait(120_000);
		list.mockResolvedValueOnce(broken);
		await wait(30_000);
		expect(shown).toEqual(["ready", 1, 0, "ready", 1, 0]);
	});

	it("workspacesChanged builds the rows of a reading again, whose failures count once", async () => {
		const { service, list, buildRows } = makeAutoRunsService();
		service.setPluginStatus(healthy());
		await settle();
		for (let i = 0; i < 3; i++) {
			buildRows.mockRejectedValueOnce(new Error("git failed"));
			service.workspacesChanged();
			await settle();
			expect(service.getState()).toMatchObject({
				kind: "error",
				sidebarRuns: [makeRow()],
			});
		}
		service.workspacesChanged();
		await settle();
		expect(service.getState().kind).toBe("ready");
		expect(list).toHaveBeenCalledTimes(1);
	});

	it("a failed row build says nothing while a newer one runs", async () => {
		const { service, buildRows } = makeAutoRunsService();
		service.setPluginStatus(healthy());
		await settle();
		const listener = vi.fn();
		service.onState(listener);
		const older = deferred<AutoRunRow[]>();
		const newer = deferred<AutoRunRow[]>();
		buildRows
			.mockReturnValueOnce(older.promise)
			.mockReturnValueOnce(newer.promise);
		service.workspacesChanged();
		service.workspacesChanged();
		older.reject(new Error("older"));
		await settle();
		expect(listener).not.toHaveBeenCalled();
		newer.resolve([makeRow({ repoName: "newer" })]);
		await settle();
		expect(rows(service.getState())[0].repoName).toBe("newer");
	});

	it("row builds that outlast the interval and keep failing are shown as an error", async () => {
		const { service, buildRows } = makeAutoRunsService();
		service.setPluginStatus(healthy());
		await settle();
		buildRows.mockImplementation(async () => {
			await new Promise((resolve) => setTimeout(resolve, 45_000));
			throw new Error("git timed out");
		});
		await wait(120_000);
		expect(service.getState()).toMatchObject({
			kind: "error",
			message: "git timed out",
			sidebarRuns: [],
		});
	});

	it("shows the rows without a root when the root cannot be named", async () => {
		const { service } = makeAutoRunsService({
			shownRoot: () => Promise.reject(new Error("no home")),
		});
		service.setPluginStatus(healthy());
		await settle();
		expect(service.getState()).toMatchObject({
			kind: "ready",
			shownRoot: null,
		});
	});

	it("stop ends the polling and silences a read in flight", async () => {
		const pending = deferred<ListResult>();
		const { service, list } = makeAutoRunsService();
		list.mockReturnValueOnce(pending.promise);
		service.setPluginStatus(healthy());
		const listener = vi.fn();
		service.onState(listener);
		service.stop();
		pending.resolve(listed(makeRun()));
		await wait(60_000);
		service.refresh();
		expect(list).toHaveBeenCalledTimes(1);
		expect(listener).not.toHaveBeenCalled();
	});
});
