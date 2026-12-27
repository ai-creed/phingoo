import type { IpcMain, IpcMainInvokeEvent, WebContents } from "electron";
import {
	AUTO_RUNS_GET_STATE,
	AUTO_RUNS_JUMP,
	AUTO_RUNS_ON_JUMP,
	AUTO_RUNS_ON_PEEK,
	AUTO_RUNS_ON_RUN_DETAIL,
	AUTO_RUNS_ON_STATE,
	AUTO_RUNS_OPEN_RUN,
	AUTO_RUNS_READ_TURN,
	AUTO_RUNS_REFRESH,
	AUTO_RUNS_RETRY_RUN,
	AUTO_RUNS_SET_VIEW,
	AutoRunIdSchema,
	AutoRunTurnRequestSchema,
	AutoRunViewSchema,
	type AutoRunJump,
	type AutoRunJumpResult,
	type InsightsShowView,
} from "../../../../shared/contracts/auto-runs.js";
import { messageOf, type AutoRunsService } from "./auto-runs-service.js";

function send(
	contents: WebContents | null,
	channel: string,
	payload: unknown,
): void {
	if (contents && !contents.isDestroyed()) contents.send(channel, payload);
}

export function registerAutoRunsIpc(deps: {
	ipcMain: Pick<IpcMain, "handle" | "removeHandler">;
	service: AutoRunsService;
	mainWindow: () => WebContents | null;
	insightsWindow: () => WebContents | null;
	raiseMainWindow: () => void;
	showInInsightsWindow: (view: InsightsShowView) => void;
}): { dispose(): void } {
	const { ipcMain, service } = deps;
	const watched = new Set<number>();
	const channels: string[] = [];

	const windows = () => [deps.mainWindow(), deps.insightsWindow()];
	const sendToViewer = (
		viewerId: number,
		channel: string,
		payload: unknown,
	) => {
		const viewer = windows().find(
			(contents) =>
				contents && !contents.isDestroyed() && contents.id === viewerId,
		);
		send(viewer ?? null, channel, payload);
	};

	/** A window that goes away or starts over must not leave its view behind. */
	function watch(contents: WebContents): void {
		const { id } = contents;
		if (watched.has(id)) return;
		watched.add(id);
		const drop = () => service.dropViewer(id);
		contents.on("did-navigate", drop);
		contents.on("render-process-gone", drop);
		contents.on("destroyed", () => {
			watched.delete(id);
			drop();
		});
	}

	function handle(
		channel: string,
		handler: (event: IpcMainInvokeEvent, payload: unknown) => unknown,
	): void {
		channels.push(channel);
		ipcMain.handle(channel, handler);
	}

	handle(AUTO_RUNS_GET_STATE, () => service.getState());
	handle(AUTO_RUNS_REFRESH, () => service.refresh());
	handle(AUTO_RUNS_SET_VIEW, (event, payload) => {
		const view = AutoRunViewSchema.parse(payload);
		watch(event.sender);
		service.setView(event.sender.id, view);
	});
	handle(AUTO_RUNS_RETRY_RUN, (event, payload) => {
		service.retryRun(event.sender.id, AutoRunIdSchema.parse(payload));
	});
	handle(AUTO_RUNS_READ_TURN, (_event, payload) => {
		const { runId, turnId, before } = AutoRunTurnRequestSchema.parse(payload);
		return service.readTurn(runId, turnId, before);
	});
	handle(AUTO_RUNS_OPEN_RUN, (_event, payload) => {
		const runId = AutoRunIdSchema.parse(payload);
		if (deps.insightsWindow() === null) return { target: "overlay" };
		deps.showInInsightsWindow({ view: "runs", runId });
		return { target: "window" };
	});
	handle(AUTO_RUNS_JUMP, async (event, payload): Promise<AutoRunJumpResult> => {
		const runId = AutoRunIdSchema.parse(payload);
		const refuse = (message: string) => ({ ok: false as const, message });
		let target: AutoRunJump | null;
		try {
			target = await service.jumpTarget(runId);
		} catch (error) {
			return refuse(messageOf(error));
		}
		if (!target) return refuse("There is no session to go to any more.");
		const main = deps.mainWindow();
		if (!main || main.isDestroyed()) {
			return refuse("The main window is closed.");
		}
		// Nobody listens there yet, so the jump would be lost.
		if (main.isLoadingMainFrame()) {
			return refuse("The main window is still loading.");
		}
		if (event.sender.id !== main.id) deps.raiseMainWindow();
		main.send(AUTO_RUNS_ON_JUMP, target);
		return { ok: true };
	});

	const unsubscribe = [
		service.onState((state) => {
			for (const contents of windows())
				send(contents, AUTO_RUNS_ON_STATE, state);
		}),
		service.onRunDetail((viewerId, event) =>
			sendToViewer(viewerId, AUTO_RUNS_ON_RUN_DETAIL, event),
		),
		service.onPeek((viewerId, event) =>
			sendToViewer(viewerId, AUTO_RUNS_ON_PEEK, event),
		),
	];

	return {
		dispose() {
			for (const off of unsubscribe) off();
			for (const channel of channels) ipcMain.removeHandler(channel);
		},
	};
}
