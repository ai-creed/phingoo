import { EventEmitter } from "node:events";
import type { IpcMain, WebContents } from "electron";
import { onTestFinished, vi } from "vitest";
import "../../../electron/preload/index";
import { createAutoRunsSources } from "../../../services/plugins/whisper/auto-runs/app-sources";
import { registerAutoRunsIpc } from "../../../services/plugins/whisper/auto-runs/auto-runs-ipc";
import {
	AUTO_RUNS_ON_JUMP,
	type AutoRunJump,
	type AutoRunsApi,
} from "../../../shared/contracts/auto-runs";
import { phingooOrigin } from "../../../shared/contracts/terminal-env";
import type { AutoRun } from "../../../shared/models/auto-run";
import { makeAutoRunsService } from "../plugins/helpers/make-auto-runs-service";
import { backend } from "./fake-desktop";
import { repo, savedWorkspace } from "./saved-workspace";

type Handler = (event: unknown, payload: unknown) => unknown;

const electron = vi.hoisted(() => ({
	exposed: {} as Record<string, unknown>,
	handlers: new Map<string, Handler>(),
	listeners: new Map<string, Set<Handler>>(),
	sender: null as unknown,
}));

vi.mock("electron", () => ({
	contextBridge: {
		exposeInMainWorld: (key: string, value: unknown) => {
			electron.exposed[key] = value;
		},
	},
	ipcRenderer: {
		invoke: async (channel: string, payload: unknown) =>
			electron.handlers.get(channel)?.({ sender: electron.sender }, payload),
		on: (channel: string, listener: Handler) => {
			const { listeners } = electron;
			listeners.set(
				channel,
				(listeners.get(channel) ?? new Set()).add(listener),
			);
		},
		once: () => {},
		removeListener: (channel: string, listener: Handler) =>
			void electron.listeners.get(channel)?.delete(listener),
		send: () => {},
		sendSync: () => null,
	},
	webUtils: {},
}));

/** What the preload hands to a window. */
export const autoRunsApi = (
	electron.exposed.phingoo as { autoRuns: AutoRunsApi }
).autoRuns;

const deliver = (channel: string, payload: unknown) => {
	for (const listener of electron.listeners.get(channel) ?? []) {
		listener({}, payload);
	}
};

/** A jump that the main process has already decided on. */
export const pushJump = (target: AutoRunJump) =>
	deliver(AUTO_RUNS_ON_JUMP, target);

/** Supervises or starts a run from a terminal of the app. */
export const fromTerminal = (id: string) => ({
	origin: phingooOrigin(id),
	since: "2026-12-09T19:12:00.000Z",
});

/**
 * The board's side of the main process: the real IPC, service and sources, on
 * top of `backend`. The board is open in the main window, or `detached`.
 */
export function startAutoRunsMain(
	runs: AutoRun[],
	{ detached = false }: { detached?: boolean } = {},
) {
	/** What the presses made the windows do, in that order. */
	const done: string[] = [];
	const contentsOf = (id: number, name: string) =>
		Object.assign(new EventEmitter(), {
			id,
			isDestroyed: () => false,
			isLoadingMainFrame: (): boolean => false,
			send: (channel: string, payload: unknown) => {
				if (channel === AUTO_RUNS_ON_JUMP) done.push(`jump in ${name}`);
				deliver(channel, payload);
			},
		});
	const main = {
		done,
		/** Null once the window is closed. */
		window: contentsOf(1, "main") as ReturnType<typeof contentsOf> | null,
	};
	const insights = detached ? contentsOf(2, "insights") : null;
	electron.sender = insights ?? main.window;

	const sources = createAutoRunsSources({
		readState: async () => ({
			version: 2,
			restorePreference: "prompt",
			activeWorkspaceId: null,
			workspaceOrder: [],
			workspaces: Object.entries(backend.folders).map(([path, workspaceId]) =>
				savedWorkspace(workspaceId, path, [], null),
			),
		}),
		openWorkspaces: () =>
			Object.entries(backend.folders).map(([path, workspaceId]) => ({
				workspaceId,
				repository: { ...repo(path), id: workspaceId },
			})),
		listWorktrees: async ({ id }) => backend.worktrees[id] ?? [],
		terminals: {
			listSessions: () => [...backend.running.values()],
			workspaceOf: () => null,
		},
		agentOf: () => null,
	});
	const { service, list } = makeAutoRunsService(sources);
	list.mockImplementation(async () => ({ ok: true, data: runs }));
	const contents = (window: unknown) => window as WebContents | null;
	const ipc = registerAutoRunsIpc({
		ipcMain: {
			handle: (channel: string, handler: Handler) =>
				void electron.handlers.set(channel, handler),
			removeHandler: (channel: string) =>
				void electron.handlers.delete(channel),
		} as unknown as IpcMain,
		service,
		mainWindow: () => contents(main.window),
		insightsWindow: () => contents(insights),
		raiseMainWindow: () => void done.push("raise main"),
		showInInsightsWindow: () => {},
	});
	service.setPluginStatus({
		state: "on-healthy",
		version: "0.25.0",
		limited: false,
	});
	onTestFinished(() => {
		ipc.dispose();
		service.stop();
	});
	return main;
}
