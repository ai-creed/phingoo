import type { PhingooDesktopApi } from "../../shared/contracts/commands";
import {
	OpenFileForEditResultSchema,
	SaveFileResultSchema,
} from "../../shared/contracts/commands";
import type { ReviewCommentChangedEvent } from "../../shared/contracts/review-comments";

/**
 * Typed wrapper around the preload bridge injected as `window.phingoo`.
 * React components should import from here rather than accessing window directly.
 */
export function getDesktopClient(): PhingooDesktopApi {
	return window.phingoo;
}

export const repository: PhingooDesktopApi["repository"] = {
	pickRoot: () => getDesktopClient().repository.pickRoot(),
	listWorktrees: (workspaceId) =>
		getDesktopClient().repository.listWorktrees(workspaceId),
	listWorktreeIds: (workspaceId) =>
		getDesktopClient().repository.listWorktreeIds(workspaceId),
	previewCreateWorktree: (workspaceId, name, baseBranch) =>
		getDesktopClient().repository.previewCreateWorktree(
			workspaceId,
			name,
			baseBranch,
		),
	createWorktree: (workspaceId, name, baseBranch) =>
		getDesktopClient().repository.createWorktree(workspaceId, name, baseBranch),
	previewRemoveWorktree: (workspaceId, worktreeId) =>
		getDesktopClient().repository.previewRemoveWorktree(
			workspaceId,
			worktreeId,
		),
	removeWorktree: (workspaceId, worktreeId) =>
		getDesktopClient().repository.removeWorktree(workspaceId, worktreeId),
	listRemoteBranches: (workspaceId) =>
		getDesktopClient().repository.listRemoteBranches(workspaceId),
	refreshRemote: (workspaceId) =>
		getDesktopClient().repository.refreshRemote(workspaceId),
};

type PtyResizeCountWindow = Window & {
	__phingooE2eTerminalDebug?: boolean;
	__phingooPtyResizeCounts?: Record<string, number>;
	/** Candidate arrays passed to `files.resolveTerminalLinks`, in call order. */
	__phingooLinkRequests?: unknown[][];
};

/** E2e seam: records each candidates array exactly as sent, only under the debug flag. */
function recordLinkRequestForE2e(candidates: unknown[]): void {
	const win = window as PtyResizeCountWindow;
	if (win.__phingooE2eTerminalDebug !== true) return;
	(win.__phingooLinkRequests ??= []).push([...candidates]);
}

/** E2e seam: per-session count of resize IPC calls, only under the debug flag. */
function countPtyResizeForE2e(sessionId: string): void {
	const win = window as PtyResizeCountWindow;
	if (win.__phingooE2eTerminalDebug !== true) return;
	const counts = (win.__phingooPtyResizeCounts ??= {});
	counts[sessionId] = (counts[sessionId] ?? 0) + 1;
}

export const terminals: PhingooDesktopApi["terminals"] = {
	create: (workspaceId, worktreeId, cwd) =>
		getDesktopClient().terminals.create(workspaceId, worktreeId, cwd),
	list: (workspaceId) => getDesktopClient().terminals.list(workspaceId),
	sendInput: (sessionId, data) =>
		getDesktopClient().terminals.sendInput(sessionId, data),
	resize: (sessionId, cols, rows) => {
		countPtyResizeForE2e(sessionId);
		return getDesktopClient().terminals.resize(sessionId, cols, rows);
	},
	stop: (sessionId) => getDesktopClient().terminals.stop(sessionId),
	onOutput: (listener) => getDesktopClient().terminals.onOutput(listener),
	onExit: (listener) => getDesktopClient().terminals.onExit(listener),
	onState: (listener) => getDesktopClient().terminals.onState(listener),
	onError: (listener) => getDesktopClient().terminals.onError(listener),
	onWatchState: (listener) =>
		getDesktopClient().terminals.onWatchState(listener),
	notifyBlur: (sessionId) => getDesktopClient().terminals.notifyBlur(sessionId),
	getWatchState: (sessionId) =>
		getDesktopClient().terminals.getWatchState(sessionId),
};

export const agentPtys: PhingooDesktopApi["agentPtys"] = {
	upsert: (msg) => getDesktopClient().agentPtys.upsert(msg),
	remove: (worktreeId, agentId) =>
		getDesktopClient().agentPtys.remove(worktreeId, agentId),
	rebindIntent: (worktreeId, agentId) =>
		getDesktopClient().agentPtys.rebindIntent(worktreeId, agentId),
	rebindCancel: (worktreeId, agentId) =>
		getDesktopClient().agentPtys.rebindCancel(worktreeId, agentId),
};

export const files: PhingooDesktopApi["files"] = {
	list: (workspaceId, worktreeId) =>
		getDesktopClient().files.list(workspaceId, worktreeId),
	listScoped: (workspaceId, worktreeId, relativeRoots) =>
		getDesktopClient().files.listScoped(workspaceId, worktreeId, relativeRoots),
	listWorktree: (workspaceId, worktreeId, opts) =>
		getDesktopClient().files.listWorktree(workspaceId, worktreeId, opts),
	resolveTerminalLinks: (workspaceId, worktreeId, candidates) => {
		recordLinkRequestForE2e(candidates);
		return getDesktopClient().files.resolveTerminalLinks(
			workspaceId,
			worktreeId,
			candidates,
		);
	},
	read: (workspaceId, worktreeId, relativePath) =>
		getDesktopClient().files.read(workspaceId, worktreeId, relativePath),
	readImage: (workspaceId, worktreeId, relativePath) =>
		getDesktopClient().files.readImage(workspaceId, worktreeId, relativePath),
	openForEdit: async (workspaceId, worktreeId, relativePath) => {
		const raw = await getDesktopClient().files.openForEdit(
			workspaceId,
			worktreeId,
			relativePath,
		);
		return OpenFileForEditResultSchema.parse(raw);
	},
	save: async (args) => {
		const raw = await getDesktopClient().files.save(args);
		return SaveFileResultSchema.parse(raw);
	},
	getPathForFile: (file) => getDesktopClient().files.getPathForFile(file),
};

export const git: PhingooDesktopApi["git"] = {
	listChanges: (workspaceId, worktreeId) =>
		getDesktopClient().git.listChanges(workspaceId, worktreeId),
	readDiff: (workspaceId, worktreeId, relativePath) =>
		getDesktopClient().git.readDiff(workspaceId, worktreeId, relativePath),
	readSummary: (workspaceId, worktreeId) =>
		getDesktopClient().git.readSummary(workspaceId, worktreeId),
	readCommitHistory: (workspaceId, worktreeId) =>
		getDesktopClient().git.readCommitHistory(workspaceId, worktreeId),
	readCommitDetail: (workspaceId, worktreeId, sha) =>
		getDesktopClient().git.readCommitDetail(workspaceId, worktreeId, sha),
	readCommitFileDiff: (workspaceId, worktreeId, sha, file) =>
		getDesktopClient().git.readCommitFileDiff(
			workspaceId,
			worktreeId,
			sha,
			file,
		),
	discardChange: (workspaceId, worktreeId, relativePath) =>
		getDesktopClient().git.discardChange(workspaceId, worktreeId, relativePath),
	getRemoteStatus: (workspaceId, worktreeId) =>
		getDesktopClient().git.getRemoteStatus(workspaceId, worktreeId),
	pushBranch: (workspaceId, worktreeId, force) =>
		getDesktopClient().git.pushBranch(workspaceId, worktreeId, force),
};

export const workspace: PhingooDesktopApi["workspace"] = {
	openRepository: (path) => getDesktopClient().workspace.openRepository(path),
	readRestoreState: () => getDesktopClient().workspace.readRestoreState(),
	writeRestoreState: (state) =>
		getDesktopClient().workspace.writeRestoreState(state),
	onOpenPicker: (listener) =>
		getDesktopClient().workspace.onOpenPicker(listener),
};

export const diagnostics: PhingooDesktopApi["diagnostics"] = {
	logShellEvent: (event) => getDesktopClient().diagnostics.logShellEvent(event),
	logAttentionEvent: (event) =>
		getDesktopClient().diagnostics.logAttentionEvent(event),
	getAgentAttentionStatus: () =>
		getDesktopClient().diagnostics.getAgentAttentionStatus(),
};

export const system: PhingooDesktopApi["system"] = {
	onUpdateAvailable: (listener) =>
		getDesktopClient().system.onUpdateAvailable(listener),
	onUpdateDownloaded: (listener) =>
		getDesktopClient().system.onUpdateDownloaded(listener),
	onUpdateError: (listener) =>
		getDesktopClient().system.onUpdateError(listener),
	installUpdate: () => getDesktopClient().system.installUpdate(),
	openExternal: (url) => getDesktopClient().system.openExternal(url),
};

export const reviewComments: PhingooDesktopApi["reviewComments"] = {
	list: (worktreeId) => getDesktopClient().reviewComments.list(worktreeId),
	create: (input) => getDesktopClient().reviewComments.create(input),
	markAddressed: (commentId) =>
		getDesktopClient().reviewComments.markAddressed(commentId),
	reopen: (commentId) => getDesktopClient().reviewComments.reopen(commentId),
	delete: (commentId) => getDesktopClient().reviewComments.delete(commentId),
	restore: (comment) => getDesktopClient().reviewComments.restore(comment),
	rebaseWorktreeIds: (mapping) =>
		getDesktopClient().reviewComments.rebaseWorktreeIds(mapping),
	onChanged: (handler: (event: ReviewCommentChangedEvent) => void) =>
		getDesktopClient().reviewComments.onChanged(handler),
	update: (commentId, body) =>
		getDesktopClient().reviewComments.update(commentId, body),
	bulkRemoveAddressed: (worktreeId, ids) =>
		getDesktopClient().reviewComments.bulkRemoveAddressed(worktreeId, ids),
};

export const agentInstall: PhingooDesktopApi["agentInstall"] = {
	listProviders: () => getDesktopClient().agentInstall.listProviders(),
	install: (ids) => getDesktopClient().agentInstall.install(ids),
	uninstall: (ids) => getDesktopClient().agentInstall.uninstall(ids),
	pickCliPath: (id) => getDesktopClient().agentInstall.pickCliPath(id),
	setCliOverride: (id, path) =>
		getDesktopClient().agentInstall.setCliOverride(id, path),
};

export const events: PhingooDesktopApi["events"] = {
	onOpenInstallModal: (handler) =>
		getDesktopClient().events.onOpenInstallModal(handler),
	onSetTheme: (handler) => getDesktopClient().events.onSetTheme(handler),
	onSettingsChanged: (cb) => getDesktopClient().events.onSettingsChanged(cb),
};

export const noteBridge: PhingooDesktopApi["noteBridge"] = {
	onRequest: (handler) => getDesktopClient().noteBridge.onRequest(handler),
	sendReply: (reply) => getDesktopClient().noteBridge.sendReply(reply),
	sendReady: () => getDesktopClient().noteBridge.sendReady(),
	sendGoodbye: () => getDesktopClient().noteBridge.sendGoodbye(),
};

// App-level signals: dirty-state push to main + close-gate handshake.
// `setEditorDirty` and `confirmClose` are fire-and-forget IPC sends; the
// dirty bit feeds main's close gate, and confirmClose resolves the renderer
// reply to the `app:requestClose` event.
export const app: PhingooDesktopApi["app"] = {
	setEditorDirty: (args) => getDesktopClient().app.setEditorDirty(args),
	confirmClose: (args) => getDesktopClient().app.confirmClose(args),
	onRequestClose: (handler) => getDesktopClient().app.onRequestClose(handler),
};

export const agentAttentionBridge: PhingooDesktopApi["agentAttentionBridge"] = {
	onRequest: (handler) =>
		getDesktopClient().agentAttentionBridge.onRequest(handler),
	sendReply: (reply) =>
		getDesktopClient().agentAttentionBridge.sendReply(reply),
	sendReady: () => getDesktopClient().agentAttentionBridge.sendReady(),
	sendGoodbye: () => getDesktopClient().agentAttentionBridge.sendGoodbye(),
};

export const plugins: PhingooDesktopApi["plugins"] = {
	list: () => getDesktopClient().plugins.list(),
	setEnabled: (id, enabled) =>
		getDesktopClient().plugins.setEnabled(id, enabled),
	reprobe: () => getDesktopClient().plugins.reprobe(),
	agentClis: () => getDesktopClient().plugins.agentClis(),
	runWhisperCommand: (command) =>
		getDesktopClient().plugins.runWhisperCommand(command),
	onStateChanged: (handler) =>
		getDesktopClient().plugins.onStateChanged(handler),
	onWhisperStateChanged: (handler) =>
		getDesktopClient().plugins.onWhisperStateChanged(handler),
	publishSamanthaSessionState: (slice) =>
		getDesktopClient().plugins.publishSamanthaSessionState(slice),
	onSamanthaHealth: (handler) =>
		getDesktopClient().plugins.onSamanthaHealth(handler),
	onSamanthaFocusWorktree: (handler) =>
		getDesktopClient().plugins.onSamanthaFocusWorktree(handler),
	reconnectSamantha: () => getDesktopClient().plugins.reconnectSamantha(),
};

export const autoRuns: PhingooDesktopApi["autoRuns"] = {
	getState: () => getDesktopClient().autoRuns.getState(),
	onState: (listener) => getDesktopClient().autoRuns.onState(listener),
	refresh: () => getDesktopClient().autoRuns.refresh(),
	setView: (view) => getDesktopClient().autoRuns.setView(view),
	retryRun: (runId) => getDesktopClient().autoRuns.retryRun(runId),
	onRunDetail: (listener) => getDesktopClient().autoRuns.onRunDetail(listener),
	onPeek: (listener) => getDesktopClient().autoRuns.onPeek(listener),
	readTurn: (request) => getDesktopClient().autoRuns.readTurn(request),
	openRun: (runId) => getDesktopClient().autoRuns.openRun(runId),
	jump: (runId) => getDesktopClient().autoRuns.jump(runId),
	onJump: (listener) => getDesktopClient().autoRuns.onJump(listener),
};
