import { app, ipcMain, nativeImage, Notification } from "electron";
import type { BrowserWindow } from "electron";
import {
	ATTENTION_HOOKS_APPLY_CHANNEL,
	ATTENTION_HOOKS_PREVIEW_CHANNEL,
	ATTENTION_HOOKS_STATUS_CHANNEL,
	AttentionHookRequestSchema,
	type AttentionHookTarget,
} from "../../shared/contracts/attention-hooks.js";
import {
	ATTENTION_EXTERNAL_VERDICT_CHANNEL,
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
import { AttentionHookHost } from "../../services/attention/attention-hook-host.js";
import {
	AttentionNotifier,
	type AttentionNotification,
} from "../../services/attention/attention-notifier.js";
import { ATTENTION_DIR_ENV } from "../../services/attention/attention-paths.js";
import {
	ExternalAttentionRouter,
	type ExternalWorktreeMatch,
} from "../../services/attention/external-attention-router.js";
import { HookInstallService } from "../../services/attention/hook-install-service.js";
import type { HookTargetId } from "../../services/attention/hook-installer/types.js";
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

// `shared/` cannot import from `services/`, so the hook-target ids are
// mirrored in the contract; this fails the build if the two drift.
type _HookTargetsInSync = [AttentionHookTarget] extends [HookTargetId]
	? [HookTargetId] extends [AttentionHookTarget]
		? true
		: never
	: never;
const _hookTargetsInSync: _HookTargetsInSync = true;
void _hookTargetsInSync;

export type AttentionRuntime = {
	/** For signal sources (hook receiver, transcript watchers). */
	signals: AttentionSignalSink;
	detector: AttentionDetectorService;
	noteOutput(terminalSessionId: string): void;
	noteResize(terminalSessionId: string): void;
	/** OSC 7501 body the program in that terminal wrote. */
	noteTerminalState(terminalSessionId: string, payload: string): void;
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
	/**
	 * The worktree of an open workspace containing this directory, resolved
	 * from main's own workspace registry (never from a renderer-sent path).
	 */
	resolveWorktree(cwd: string): Promise<ExternalWorktreeMatch | null>;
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
		// External sessions belong to the hook host's watcher (below).
		externalSessions: false,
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
		log: (event) => log(event),
	});

	const log = (event: Parameters<AgentAttentionLogger["append"]>[0]) => {
		deps.agentAttentionLogger?.append(event).catch(() => {});
	};

	// Agents started outside the app (hooks / transcripts): notified like any
	// other, and shown on the worktree whose directory they run in.
	const externalRouter = new ExternalAttentionRouter({
		resolveWorktree: deps.resolveWorktree,
		notify: (input) => {
			notifier.handleVerdict(input);
		},
		sendExternalVerdict: (event) =>
			send(ATTENTION_EXTERNAL_VERDICT_CHANNEL, event),
		log,
	});

	// Hook receiver + external-session watcher. They read the user's real
	// ~/.phingoo spool and agent transcripts, so an e2e run only starts them
	// when it points the spool somewhere of its own (and then reads no
	// transcripts at all).
	const e2e = process.env.PHINGOO_E2E === "1";
	const hooksAllowed = !e2e || Boolean(process.env[ATTENTION_DIR_ENV]);
	const hookHost = new AttentionHookHost({
		sink: detector,
		isOwned: ({ cli, cwd }) => cwd !== null && detector.ownsAgentAt(cwd, cli),
		onExternalChange: (change) => void externalRouter.handleChange(change),
		enabled: hooksAllowed && readSettings().detector === "screen",
		...(e2e ? { transcriptRoots: {} } : {}),
	});

	// One-way and fire-and-forget; invalid payloads are dropped.
	const onSyncContext = (_event: Electron.IpcMainEvent, raw: unknown) => {
		const parsed = AttentionSyncContextSchema.safeParse(raw);
		if (!parsed.success) return;
		coordinator.applyContext(parsed.data);
		if (parsed.data.resync) externalRouter.replay(parsed.data.workspaceId);
	};
	ipcMain.on(ATTENTION_SYNC_CONTEXT_CHANNEL, onSyncContext);

	// Hook installer (Settings → Attention). Explicit opt-in: these handlers
	// are the only callers, and each names one CLI by id — no paths cross IPC.
	// E2E seam: the installer edits files under the user's home; an e2e run
	// points it at a throwaway one.
	const e2eHome = e2e ? process.env.PHINGOO_E2E_ATTENTION_HOME : undefined;
	const hookInstaller = new HookInstallService(
		e2eHome ? { home: e2eHome } : {},
	);
	ipcMain.handle(ATTENTION_HOOKS_STATUS_CHANNEL, () => hookInstaller.status());
	ipcMain.handle(ATTENTION_HOOKS_PREVIEW_CHANNEL, (_event, raw: unknown) => {
		const { target, action } = AttentionHookRequestSchema.parse(raw);
		return hookInstaller.preview(target, action);
	});
	ipcMain.handle(ATTENTION_HOOKS_APPLY_CHANNEL, (_event, raw: unknown) => {
		const { target, action } = AttentionHookRequestSchema.parse(raw);
		return hookInstaller.apply(target, action);
	});

	return {
		signals: detector,
		detector,
		noteOutput: (id) => detector.noteOutput(id),
		noteResize: (id) => detector.noteResize(id),
		noteTerminalState: (id, payload) => detector.noteTerminalState(id, payload),
		noteExit: (id, exitCode) => coordinator.noteExit(id, exitCode),
		applySettings: (settings) => {
			coordinator.applySettings(settings);
			const on = hooksAllowed && settings.detector === "screen";
			hookHost.setEnabled(on);
			// "legacy" withdraws every verdict, the external ones included.
			if (!on) externalRouter.withdrawAll();
		},
		dispose() {
			ipcMain.removeListener(ATTENTION_SYNC_CONTEXT_CHANNEL, onSyncContext);
			ipcMain.removeHandler(ATTENTION_HOOKS_STATUS_CHANNEL);
			ipcMain.removeHandler(ATTENTION_HOOKS_PREVIEW_CHANNEL);
			ipcMain.removeHandler(ATTENTION_HOOKS_APPLY_CHANNEL);
			hookHost.dispose();
			externalRouter.dispose();
			coordinator.dispose();
			detector.dispose();
			liveNotifications.clear();
		},
	};
}
