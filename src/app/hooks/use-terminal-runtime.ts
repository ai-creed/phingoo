import { useCallback, useMemo, useRef } from "react";
import type { WorkspaceAction } from "../../features/workspace/logic/workspace-state";
import type { UseActiveWorkspace } from "./use-active-workspace";
import type { ProcessSession } from "../../../shared/models/process-session";
import {
	useTerminalSession,
	type UseTerminalSessionResult,
} from "../../features/terminals/hooks/use-terminal-session";
import { deriveAttentionState } from "../../features/terminals/logic/process-attention";
import { consumeOutputPreview } from "../../features/terminals/logic/output-preview";
import { terminalRegistry } from "../../features/terminals/logic/terminal-registry";
import { logRendererShellEvent } from "../../features/terminals/logic/shell-event-logger";
import { classifyOutput } from "../../features/terminals/logic/agent-attention";
import { diagnostics } from "../../lib/desktop-client";
import type { AgentAttentionReason } from "../../../shared/models/agent-attention";

type Options = Pick<
	UseActiveWorkspace,
	"appWorkspacesRef" | "createScopedWorkspaceDispatch"
> & {
	getVisibleProcessIds: () => readonly string[];
	getActiveWorktreeId: () => string | null | undefined;
};

/**
 * Owns the terminal session runtime: subscribes to PTY output/exit/error
 * events, routes them to the owning workspace's reducer (active or inactive),
 * tracks an in-memory output preview buffer, and emits binding-change logs
 * for diagnostics.
 */
export type UseTerminalRuntime = UseTerminalSessionResult & {
	findProcessByTerminalSessionId: (
		terminalSessionId: string,
	) => { process: ProcessSession; workspaceId: string } | null;
};

export function useTerminalRuntime(options: Options): UseTerminalRuntime {
	const {
		appWorkspacesRef,
		createScopedWorkspaceDispatch,
		getVisibleProcessIds,
		getActiveWorktreeId,
	} = options;

	const outputPreviewBuffersRef = useRef<Map<string, string>>(new Map());
	// The last classified agent reason per terminal session ID, for onExit.
	const lastAgentReasonBySessionRef = useRef<Map<string, AgentAttentionReason>>(
		new Map(),
	);

	const findProcessByTerminalSessionId = useCallback(
		(
			terminalSessionId: string,
		): { process: ProcessSession; workspaceId: string } | null => {
			for (const ws of Object.values(appWorkspacesRef.current.workspacesById)) {
				if (!ws.workspaceState) continue;
				const process = Object.values(
					ws.workspaceState.processSessionsById,
				).find((p) => p.terminalSessionId === terminalSessionId);
				if (process) return { process, workspaceId: ws.workspaceId };
			}
			return null;
		},
		[appWorkspacesRef],
	);

	const handlers = useMemo(
		() => ({
			onOutput: (event: { sessionId: string; data: string }) => {
				const found = findProcessByTerminalSessionId(event.sessionId);
				if (!found) return;
				terminalRegistry.write(event.sessionId, event.data);
				const priorBuffer =
					outputPreviewBuffersRef.current.get(event.sessionId) ?? "";
				const previewUpdate = consumeOutputPreview(priorBuffer, event.data);
				if (previewUpdate.nextBuffer) {
					outputPreviewBuffersRef.current.set(
						event.sessionId,
						previewUpdate.nextBuffer,
					);
				} else {
					outputPreviewBuffersRef.current.delete(event.sessionId);
				}
				const { process, workspaceId: ownerWsId } = found;
				// Self-reporting mode (spec §5): once this worktree's agent reports
				// over MCP, terminal heuristics for AGENT processes are noise — skip
				// the classifier (and its telemetry) entirely and record plain
				// activity. Plain shells in the same worktree keep their legacy
				// error/failed patterns: the agent vouches for itself, not for
				// neighboring build/test shells.
				const ownerSession =
					appWorkspacesRef.current.workspacesById[ownerWsId]?.workspaceState
						?.sessionsByWorktreeId[process.worktreeId] ?? null;
				const selfReporting =
					process.agentDetected === true &&
					ownerSession?.mcpReportingActive === true;
				const now = Date.now();
				let agentReason: AgentAttentionReason | null = null;
				if (process.agentDetected && !selfReporting) {
					const classified = classifyOutput(event.data, {
						// Fires only on a non-active actionable verdict (the
						// classifier throttles); one-way fire-and-forget IPC.
						emit: (verdict) =>
							diagnostics.logAttentionEvent({
								type: "classifier",
								ts: now,
								worktreeId: process.worktreeId,
								processId: process.id,
								provider: process.provider ?? null,
								state: verdict.state,
								matchedPattern: verdict.matchedPattern,
								inputSample: verdict.inputSample,
								// `inputPrev` = up to 200 chars of output that
								// preceded the matched chunk, for post-hoc
								// analysis of classifier false positives. The
								// pure classifier has no buffer so it hardcodes
								// ""; this callsite owns the real preceding
								// context. `priorBuffer` is the session's
								// rolling output buffer read BEFORE
								// `event.data` was incorporated, so it cleanly
								// excludes the current chunk (no overlap).
								inputPrev: priorBuffer.slice(-200),
							}),
					});
					if (classified !== null) {
						agentReason = {
							state: classified,
							source: "terminal",
							summary: previewUpdate.preview ?? classified,
							nextAction: null,
							reportedAt: now,
						};
						lastAgentReasonBySessionRef.current.set(
							event.sessionId,
							agentReason,
						);
					}
				}
				const action: WorkspaceAction = {
					type: "session/recordProcessOutput",
					worktreeId: process.worktreeId,
					processId: process.id,
					attentionState: selfReporting
						? "activity"
						: deriveAttentionState(event.data),
					at: now,
					isViewed:
						getVisibleProcessIds().includes(process.id) &&
						process.worktreeId === getActiveWorktreeId(),
					lastOutputPreview: previewUpdate.preview,
					agentReason,
					// Pin the output to its originating session, like the exit, error
					// and lifecycle actions below: a restart gives the process a new
					// one, which late events of the old one must not mark.
					onlyIfTerminalSessionId: event.sessionId,
				};
				createScopedWorkspaceDispatch(ownerWsId)(action);
			},
			onExit: (event: { sessionId: string; exitCode: number | null }) => {
				const found = findProcessByTerminalSessionId(event.sessionId);
				if (!found) return;
				outputPreviewBuffersRef.current.delete(event.sessionId);
				const lastAgentReason =
					lastAgentReasonBySessionRef.current.get(event.sessionId) ?? null;
				lastAgentReasonBySessionRef.current.delete(event.sessionId);
				const { process, workspaceId: ownerWsId } = found;
				const dispatch = createScopedWorkspaceDispatch(ownerWsId);
				dispatch({
					type: "session/updateProcessStatus",
					processId: process.id,
					status: "exited",
					exitCode: event.exitCode ?? null,
					at: Date.now(),
					onlyIfTerminalSessionId: event.sessionId,
				});
				// `process` is a snapshot captured before that dispatch ran,
				// so agentDetected here still reflects the pre-exit state. The
				// reducer resets agentDetected on the status transition, but the
				// lifecycle reason emitted below is keyed off pre-exit detection.
				if (process.agentDetected) {
					if (event.exitCode != null && event.exitCode !== 0) {
						dispatch({
							type: "session/reportProcessAgentAttention",
							worktreeId: process.worktreeId,
							processId: process.id,
							reason: {
								state: "failed",
								source: "lifecycle",
								summary: `exited with code ${event.exitCode}`,
								nextAction: null,
								reportedAt: Date.now(),
							},
							onlyIfTerminalSessionId: event.sessionId,
						});
					} else if (
						event.exitCode === 0 &&
						lastAgentReason?.state === "ready"
					) {
						// Promote terminal ready to lifecycle so it persists after exit.
						dispatch({
							type: "session/reportProcessAgentAttention",
							worktreeId: process.worktreeId,
							processId: process.id,
							reason: {
								state: "ready",
								source: "lifecycle",
								summary: lastAgentReason.summary,
								nextAction: null,
								reportedAt: Date.now(),
							},
							onlyIfTerminalSessionId: event.sessionId,
						});
					}
				}
				void logRendererShellEvent({
					event: "terminal-binding-changed",
					windowId: null,
					triggerEventId: null,
					reasonKind: "process_exit",
					reason: "pty_exit",
					isExpected: false,
					expectedBecause: null,
					data: {
						previousBinding: {
							terminalSessionId: event.sessionId,
							processId: process.id,
							workspaceId: ownerWsId,
						},
						nextBinding: null,
					},
				});
			},
			onError: (event: { sessionId: string }) => {
				const found = findProcessByTerminalSessionId(event.sessionId);
				if (!found) return;
				outputPreviewBuffersRef.current.delete(event.sessionId);
				lastAgentReasonBySessionRef.current.delete(event.sessionId);
				const { process, workspaceId: ownerWsId } = found;
				const dispatch = createScopedWorkspaceDispatch(ownerWsId);
				dispatch({
					type: "session/updateProcessStatus",
					processId: process.id,
					status: "error",
					exitCode: null,
					at: Date.now(),
					onlyIfTerminalSessionId: event.sessionId,
				});
				if (process.agentDetected) {
					dispatch({
						type: "session/reportProcessAgentAttention",
						worktreeId: process.worktreeId,
						processId: process.id,
						reason: {
							state: "failed",
							source: "lifecycle",
							summary: "terminal error",
							nextAction: null,
							reportedAt: Date.now(),
						},
						onlyIfTerminalSessionId: event.sessionId,
					});
				}
			},
		}),
		[
			appWorkspacesRef,
			findProcessByTerminalSessionId,
			createScopedWorkspaceDispatch,
			getVisibleProcessIds,
			getActiveWorktreeId,
		],
	);

	const session = useTerminalSession(handlers);
	return {
		...session,
		findProcessByTerminalSessionId,
	};
}
