// @vitest-environment node
import { EventEmitter } from "node:events";
import type { IpcMain, WebContents } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerAutoRunsIpc } from "../../../../services/plugins/whisper/auto-runs/auto-runs-ipc.js";
import type { AutoRunsService } from "../../../../services/plugins/whisper/auto-runs/auto-runs-service.js";
import * as contract from "../../../../shared/contracts/auto-runs.js";

const RUN_ID = "ar_20261226101500_ab12";

function fakeContents(id: number) {
	let destroyed = false;
	const contents = Object.assign(new EventEmitter(), {
		id,
		send: vi.fn(),
		isDestroyed: () => destroyed,
		isLoadingMainFrame: (): boolean => false,
		destroy() {
			destroyed = true;
			contents.emit("destroyed");
		},
	});
	return contents;
}

type Contents = ReturnType<typeof fakeContents>;
type Handler = (event: { sender: Contents }, ...args: unknown[]) => unknown;

function fakeService() {
	const listeners: {
		state?: Parameters<AutoRunsService["onState"]>[0];
		detail?: Parameters<AutoRunsService["onRunDetail"]>[0];
		peek?: Parameters<AutoRunsService["onPeek"]>[0];
	} = {};
	const off = { state: vi.fn(), detail: vi.fn(), peek: vi.fn() };
	const service = {
		getState: vi.fn(() => ({ kind: "loading" as const })),
		onState: vi.fn((cb) => {
			listeners.state = cb;
			return off.state;
		}),
		onRunDetail: vi.fn((cb) => {
			listeners.detail = cb;
			return off.detail;
		}),
		onPeek: vi.fn((cb) => {
			listeners.peek = cb;
			return off.peek;
		}),
		refresh: vi.fn(),
		setView: vi.fn(),
		dropViewer: vi.fn(),
		retryRun: vi.fn(),
		readTurn: vi.fn(async () => ({
			ok: true as const,
			entries: [],
			nextCursor: null,
		})),
		jumpTarget: vi.fn(
			async (): Promise<contract.AutoRunJump | null> => ({
				kind: "workspace",
				workspaceId: "w1",
			}),
		),
		setPluginStatus: vi.fn(),
		pluginProbed: vi.fn(),
		workspacesChanged: vi.fn(),
		stop: vi.fn(),
	};
	return { service, listeners, off };
}

function setup() {
	const handlers = new Map<string, Handler>();
	const ipcMain = {
		handle: vi.fn((channel: string, handler: Handler) => {
			handlers.set(channel, handler);
		}),
		removeHandler: vi.fn((channel: string) => {
			handlers.delete(channel);
		}),
	};
	const { service, listeners, off } = fakeService();
	const main = fakeContents(1);
	const windows: { insights: Contents | null } = { insights: null };
	const calls: string[] = [];
	main.send.mockImplementation((channel: string) => {
		calls.push(`send ${channel}`);
	});
	const raiseMainWindow = vi.fn(() => {
		calls.push("raise");
	});
	const showInInsightsWindow = vi.fn();
	const ipc = registerAutoRunsIpc({
		ipcMain: ipcMain as unknown as Pick<IpcMain, "handle" | "removeHandler">,
		service,
		mainWindow: () => main as unknown as WebContents,
		insightsWindow: () => windows.insights as unknown as WebContents | null,
		raiseMainWindow,
		showInInsightsWindow,
	});
	// Async so that a handler that throws reads as a rejected invoke.
	const invoke = async (
		channel: string,
		sender: Contents,
		...args: unknown[]
	) => {
		const handler = handlers.get(channel);
		if (!handler) throw new Error(`no handler for ${channel}`);
		return handler({ sender }, ...args);
	};
	return {
		ipc,
		handlers,
		service,
		listeners,
		off,
		main,
		windows,
		calls,
		raiseMainWindow,
		showInInsightsWindow,
		invoke,
	};
}

let t: ReturnType<typeof setup>;
beforeEach(() => {
	t = setup();
});

describe("auto-runs ipc requests", () => {
	it("handlers reject a bad id before the service is called", async () => {
		const bad = "/etc/passwd";
		const turn = { runId: RUN_ID, turnId: "t-1", before: null };
		const requests: [string, unknown][] = [
			[contract.AUTO_RUNS_SET_VIEW, { visible: true, runId: bad }],
			[contract.AUTO_RUNS_RETRY_RUN, bad],
			[contract.AUTO_RUNS_READ_TURN, { ...turn, runId: bad }],
			[contract.AUTO_RUNS_READ_TURN, { ...turn, turnId: bad }],
			[contract.AUTO_RUNS_READ_TURN, { ...turn, before: bad }],
			[contract.AUTO_RUNS_OPEN_RUN, bad],
			[contract.AUTO_RUNS_JUMP, bad],
		];
		t.windows.insights = fakeContents(2);

		for (const [channel, payload] of requests) {
			await expect(t.invoke(channel, t.main, payload)).rejects.toThrow();
		}

		for (const method of [
			t.service.setView,
			t.service.retryRun,
			t.service.readTurn,
			t.service.jumpTarget,
			t.showInInsightsWindow,
		]) {
			expect(method).not.toHaveBeenCalled();
		}
	});

	it("passes each request on with the sender as the viewer", async () => {
		const sender = fakeContents(7);
		const view = { visible: true, runId: RUN_ID };

		await t.invoke(contract.AUTO_RUNS_REFRESH, sender);
		await t.invoke(contract.AUTO_RUNS_SET_VIEW, sender, view);
		await t.invoke(contract.AUTO_RUNS_RETRY_RUN, sender, RUN_ID);
		await t.invoke(contract.AUTO_RUNS_READ_TURN, sender, {
			runId: RUN_ID,
			turnId: "t-1",
			before: "c1",
		});

		expect(await t.invoke(contract.AUTO_RUNS_GET_STATE, sender)).toEqual({
			kind: "loading",
		});
		expect(t.service.refresh).toHaveBeenCalledOnce();
		expect(t.service.setView).toHaveBeenCalledWith(7, view);
		expect(t.service.retryRun).toHaveBeenCalledWith(7, RUN_ID);
		expect(t.service.readTurn).toHaveBeenCalledWith(RUN_ID, "t-1", "c1");
	});
});

describe("auto-runs ipc pushes", () => {
	it("pushes state to the main and to the detached window", () => {
		const insights = fakeContents(2);
		t.windows.insights = insights;

		t.listeners.state?.({ kind: "loading" });

		for (const contents of [t.main, insights]) {
			expect(contents.send).toHaveBeenCalledWith(contract.AUTO_RUNS_ON_STATE, {
				kind: "loading",
			});
		}
	});

	it("sends run detail and peek bytes only to the window that opened the run", () => {
		const insights = fakeContents(2);
		t.windows.insights = insights;
		const detail = {
			runId: RUN_ID,
			ok: false as const,
			failedAt: 1,
			message: "no",
		};
		const peek = {
			runId: RUN_ID,
			agent: "claude",
			kind: "unavailable" as const,
		};

		t.listeners.detail?.(2, detail);
		t.listeners.peek?.(2, peek);

		expect(insights.send.mock.calls).toEqual([
			[contract.AUTO_RUNS_ON_RUN_DETAIL, detail],
			[contract.AUTO_RUNS_ON_PEEK, peek],
		]);
		expect(t.main.send).not.toHaveBeenCalled();
	});

	it("sends nothing to a destroyed or missing window", () => {
		const insights = fakeContents(2);
		t.windows.insights = insights;
		insights.destroy();
		t.main.destroy();

		t.listeners.state?.({ kind: "loading" });
		t.listeners.detail?.(2, {
			runId: RUN_ID,
			ok: false,
			failedAt: 1,
			message: "no",
		});
		t.listeners.peek?.(9, {
			runId: RUN_ID,
			agent: "claude",
			kind: "unavailable",
		});

		expect(t.main.send).not.toHaveBeenCalled();
		expect(insights.send).not.toHaveBeenCalled();
	});

	it("forgets a window's view when it is destroyed, reloads or crashes", async () => {
		const viewer = fakeContents(5);
		const view = { visible: true, runId: RUN_ID };
		await t.invoke(contract.AUTO_RUNS_SET_VIEW, viewer, view);
		await t.invoke(contract.AUTO_RUNS_SET_VIEW, viewer, view);

		for (const event of ["did-navigate", "render-process-gone"]) {
			t.service.dropViewer.mockClear();
			viewer.emit(event);
			expect(t.service.dropViewer.mock.calls).toEqual([[5]]);
		}
		t.service.dropViewer.mockClear();
		viewer.destroy();
		expect(t.service.dropViewer.mock.calls).toEqual([[5]]);
	});

	it("dispose removes the handlers and the service listeners", () => {
		t.ipc.dispose();

		expect(t.handlers.size).toBe(0);
		expect(t.off.state).toHaveBeenCalledOnce();
		expect(t.off.detail).toHaveBeenCalledOnce();
		expect(t.off.peek).toHaveBeenCalledOnce();
	});
});

describe("auto-runs ipc opening and jumping", () => {
	it("openRun shows the run in the open window, else asks for the overlay", async () => {
		expect(await t.invoke(contract.AUTO_RUNS_OPEN_RUN, t.main, RUN_ID)).toEqual(
			{ target: "overlay" },
		);
		expect(t.showInInsightsWindow).not.toHaveBeenCalled();

		t.windows.insights = fakeContents(2);

		expect(await t.invoke(contract.AUTO_RUNS_OPEN_RUN, t.main, RUN_ID)).toEqual(
			{ target: "window" },
		);
		expect(t.showInInsightsWindow).toHaveBeenCalledWith({
			view: "runs",
			runId: RUN_ID,
		});
	});

	it("a jump from the detached window raises the main window, then sends the target", async () => {
		const insights = fakeContents(2);
		t.windows.insights = insights;

		expect(await t.invoke(contract.AUTO_RUNS_JUMP, insights, RUN_ID)).toEqual({
			ok: true,
		});

		expect(t.service.jumpTarget).toHaveBeenCalledWith(RUN_ID);
		expect(t.calls).toEqual(["raise", `send ${contract.AUTO_RUNS_ON_JUMP}`]);
		expect(t.main.send).toHaveBeenCalledWith(contract.AUTO_RUNS_ON_JUMP, {
			kind: "workspace",
			workspaceId: "w1",
		});
		expect(insights.send).not.toHaveBeenCalled();

		t.calls.length = 0;
		await t.invoke(contract.AUTO_RUNS_JUMP, t.main, RUN_ID);
		expect(t.calls).toEqual([`send ${contract.AUTO_RUNS_ON_JUMP}`]);
	});

	it.each<[string, string, () => void]>([
		[
			"no target",
			"There is no session to go to any more.",
			() => t.service.jumpTarget.mockResolvedValue(null),
		],
		[
			"a service that fails",
			"no terminals",
			() => t.service.jumpTarget.mockRejectedValue(new Error("no terminals")),
		],
		[
			"a main window that is destroyed",
			"The main window is closed.",
			() => t.main.destroy(),
		],
		[
			"a main window that is loading",
			"The main window is still loading.",
			() => void (t.main.isLoadingMainFrame = () => true),
		],
	])(
		"a jump with %s sends nothing and says so",
		async (_, message, happens) => {
			happens();

			expect(
				await t.invoke(contract.AUTO_RUNS_JUMP, fakeContents(2), RUN_ID),
			).toEqual({ ok: false, message });

			expect(t.raiseMainWindow).not.toHaveBeenCalled();
			expect(t.main.send).not.toHaveBeenCalled();
		},
	);
});
