// @vitest-environment node
import { beforeAll, describe, expect, it, vi } from "vitest";
import * as contract from "../../../../shared/contracts/auto-runs.js";
import type { PhingooDesktopApi } from "../../../../shared/contracts/commands.js";

const h = vi.hoisted(() => ({
	exposed: {} as Record<string, unknown>,
	ipcRenderer: {
		invoke: vi.fn(),
		on: vi.fn(),
		once: vi.fn(),
		removeListener: vi.fn(),
		send: vi.fn(),
		sendSync: vi.fn(() => null),
	},
}));

vi.mock("electron", () => ({
	contextBridge: {
		exposeInMainWorld: (key: string, value: unknown) => {
			h.exposed[key] = value;
		},
	},
	ipcRenderer: h.ipcRenderer,
	webUtils: {},
}));

const RUN_ID = "ar_20261226101500_ab12";
let api: PhingooDesktopApi["autoRuns"];

beforeAll(async () => {
	await import("../../../../electron/preload/index.js");
	api = (h.exposed.phingoo as PhingooDesktopApi).autoRuns;
});

// The preload repeats the channel names, so that the sandbox never loads Zod.
describe("auto-runs preload channels", () => {
	it("invokes the contract's channels", () => {
		const view = { visible: true, runId: RUN_ID };
		const turn = { runId: RUN_ID, turnId: "t-1", before: null };
		h.ipcRenderer.invoke.mockClear();

		void api.getState();
		void api.refresh();
		void api.setView(view);
		void api.retryRun(RUN_ID);
		void api.readTurn(turn);
		void api.openRun(RUN_ID);
		void api.jump(RUN_ID);

		expect(h.ipcRenderer.invoke.mock.calls).toEqual([
			[contract.AUTO_RUNS_GET_STATE],
			[contract.AUTO_RUNS_REFRESH],
			[contract.AUTO_RUNS_SET_VIEW, view],
			[contract.AUTO_RUNS_RETRY_RUN, RUN_ID],
			[contract.AUTO_RUNS_READ_TURN, turn],
			[contract.AUTO_RUNS_OPEN_RUN, RUN_ID],
			[contract.AUTO_RUNS_JUMP, RUN_ID],
		]);
	});

	it.each([
		["onState", contract.AUTO_RUNS_ON_STATE],
		["onRunDetail", contract.AUTO_RUNS_ON_RUN_DETAIL],
		["onPeek", contract.AUTO_RUNS_ON_PEEK],
		["onJump", contract.AUTO_RUNS_ON_JUMP],
	] as const)("%s hands on the payload and unsubscribes", (name, channel) => {
		h.ipcRenderer.on.mockClear();
		h.ipcRenderer.removeListener.mockClear();
		const listener = vi.fn();

		const off = api[name](listener);
		const [subscribed, handler] = h.ipcRenderer.on.mock.calls[0];
		handler({}, "payload");
		off();

		expect(subscribed).toBe(channel);
		expect(listener).toHaveBeenCalledWith("payload");
		expect(h.ipcRenderer.removeListener).toHaveBeenCalledWith(channel, handler);
	});
});
