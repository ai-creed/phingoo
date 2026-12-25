import { app, ipcMain, nativeImage, Notification } from "electron";
import type { BrowserWindow } from "electron";
import {
	ATTENTION_FOCUS_SESSION_CHANNEL,
	ATTENTION_SYNC_CONTEXT_CHANNEL,
	ATTENTION_VERDICT_CHANNEL,
	AttentionSyncContextSchema,
	type AttentionFocusSessionEvent,
} from "../../shared/contracts/events.js";
import {
	DEFAULT_PERSISTED_SETTINGS,
	type AttentionSettings,
} from "../../shared/models/persisted-settings.js";
import { AttentionCoordinator } from "../../services/attention/attention-coordinator.js";
import {
	AttentionDetectorService,
	type AttentionMirror,
	type AttentionSignalSink,
} from "../../services/attention/attention-detector-service.js";
import {
	AttentionNotifier,
	type AttentionNotification,
} from "../../services/attention/attention-notifier.js";
import type { AgentAttentionLogger } from "../../services/diagnostics/agent-attention-logger.js";
import type { SettingsService } from "../../services/settings/settings-service.js";

// Thin main-process wiring for the attention detector (spec
// docs/superpowers/specs/2026-12-25-attention-detector-design.md). All
// decisions live in services/attention/; this file only connects them to
// Electron: IPC channels, the Notification API, the dock/taskbar badge.

// 16x16 red dot, used as the Windows taskbar overlay (Windows has no numeric
// badge API; macOS/Linux use app.setBadgeCount).
const OVERLAY_DOT_PNG =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAZ0lEQVR42mN46uHLQAnGJigLxB1AfBmIf0HxZaiYLCEDUqAa/uPAv6BqsBqQgkcjOk5BN0CWgM3YXCKLbEAHCZphuAPZgMtkGHAZ2YBfZBjwi6oGUOwFigOR4mikOCFRJSlTJTORjAFZgRQjJbXPWwAAAABJRU5ErkJggg==";

export type AttentionRuntime = {
	/** For signal sources (hook receiver, transcript watchers). */
	signals: AttentionSignalSink;
	detector: AttentionDetectorService;
	noteOutput(terminalSessionId: string): void;
	noteResize(terminalSessionId: string): void;
	noteExit(terminalSessionId: string, exitCode: number | null): void;
	/** Call after every settings save. */
	applySettings(settings: AttentionSettings): void;
	dispose(): void;
};

type E2eHooks = { attentionNotifications?: AttentionNotification[] };

export function createAttentionRuntime(deps: {
	mainWindow: BrowserWindow;
	settingsService: Pick<SettingsService, "lastSaved">;
	agentAttentionLogger?: Pick<AgentAttentionLogger, "append">;
	getMirror(terminalSessionId: string): AttentionMirror | undefined;
	getSessionCwd(terminalSessionId: string): string | null;
}): AttentionRuntime {
	const { mainWindow } = deps;

	const readSettings = (): AttentionSettings => {
		try {
			return deps.settingsService.lastSaved().attention;
		} catch {
			return DEFAULT_PERSISTED_SETTINGS.attention; // not loaded yet
		}
	};

	const windowAlive = () =>
		!mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed();
	const send = (channel: string, payload: unknown) => {
		if (windowAlive()) mainWindow.webContents.send(channel, payload);
	};

	// Notifications must stay referenced until dismissed or the click handler
	// can be garbage-collected with them.
	const liveNotifications = new Set<Notification>();
	const e2eLog: AttentionNotification[] | null =
		process.env.PHINGOO_E2E === "1" ? [] : null;
	if (e2eLog) {
		const g = globalThis as { __PHINGOO_E2E_HOOKS__?: E2eHooks };
		g.__PHINGOO_E2E_HOOKS__ = {
			...g.__PHINGOO_E2E_HOOKS__,
			attentionNotifications: e2eLog,
		};
	}

	const show = (n: AttentionNotification) => {
		e2eLog?.push(n);
		if (!Notification.isSupported()) return;
		const notification = new Notification({
			title: n.title,
			body: n.body,
			silent: n.silent,
		});
		liveNotifications.add(notification);
		const release = () => liveNotifications.delete(notification);
		notification.on("close", release);
		notification.on("failed", release);
		notification.on("click", () => {
			release();
			if (!windowAlive()) return;
			if (mainWindow.isMinimized()) mainWindow.restore();
			mainWindow.show();
			mainWindow.focus();
			if (n.terminalSessionId !== null) {
				const payload: AttentionFocusSessionEvent = {
					terminalSessionId: n.terminalSessionId,
				};
				send(ATTENTION_FOCUS_SESSION_CHANNEL, payload);
			}
		});
		notification.show();
	};

	const setBadgeCount = (count: number) => {
		if (process.platform === "win32") {
			if (mainWindow.isDestroyed()) return;
			mainWindow.setOverlayIcon(
				count > 0 ? nativeImage.createFromDataURL(OVERLAY_DOT_PNG) : null,
				count > 0 ? `${count} agent${count === 1 ? "" : "s"} waiting` : "",
			);
			return;
		}
		// macOS dock badge / Linux Unity launcher count; a no-op elsewhere.
		app.setBadgeCount(count);
	};

	const detector = new AttentionDetectorService({
		getMirror: deps.getMirror,
		enabled: readSettings().detector === "screen",
	});
	const notifier = new AttentionNotifier({
		getSettings: readSettings,
		isWindowFocused: () => !mainWindow.isDestroyed() && mainWindow.isFocused(),
		show,
		setBadgeCount,
	});
	const coordinator = new AttentionCoordinator({
		detector,
		notifier,
		getSessionCwd: deps.getSessionCwd,
		sendVerdict: (event) => send(ATTENTION_VERDICT_CHANNEL, event),
		log: (event) => {
			deps.agentAttentionLogger?.append(event).catch(() => {});
		},
	});

	// One-way and fire-and-forget; invalid payloads are dropped.
	const onSyncContext = (_event: Electron.IpcMainEvent, raw: unknown) => {
		const parsed = AttentionSyncContextSchema.safeParse(raw);
		if (parsed.success) coordinator.applyContext(parsed.data);
	};
	ipcMain.on(ATTENTION_SYNC_CONTEXT_CHANNEL, onSyncContext);

	return {
		signals: detector,
		detector,
		noteOutput: (id) => detector.noteOutput(id),
		noteResize: (id) => detector.noteResize(id),
		noteExit: (id, exitCode) => coordinator.noteExit(id, exitCode),
		applySettings: (settings) => coordinator.applySettings(settings),
		dispose() {
			ipcMain.removeListener(ATTENTION_SYNC_CONTEXT_CHANNEL, onSyncContext);
			coordinator.dispose();
			detector.dispose();
			liveNotifications.clear();
		},
	};
}
