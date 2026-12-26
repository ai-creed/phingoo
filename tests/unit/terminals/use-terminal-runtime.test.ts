import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("../../../src/lib/desktop-client", () => ({
	terminals: {
		create: vi.fn(),
		sendInput: vi.fn(),
		resize: vi.fn(),
		stop: vi.fn(),
		list: vi.fn(),
		onOutput: vi.fn(() => vi.fn()),
		onExit: vi.fn(() => vi.fn()),
		onState: vi.fn(() => vi.fn()),
		onError: vi.fn(() => vi.fn()),
	},
	diagnostics: {
		logShellEvent: vi.fn(() => Promise.resolve()),
		logAttentionEvent: vi.fn(),
	},
}));

vi.mock("../../../src/features/terminals/logic/terminal-registry", () => ({
	terminalRegistry: {
		start: vi.fn(),
		write: vi.fn(),
		release: vi.fn(),
		has: vi.fn(() => false),
	},
}));

import { useTerminalRuntime } from "../../../src/app/hooks/use-terminal-runtime";
import { terminalRegistry } from "../../../src/features/terminals/logic/terminal-registry";

const TERM_ID = "term-runtime-replay";

type Options = Parameters<typeof useTerminalRuntime>[0];
type OutputCb = (e: { sessionId: string; data: string }) => void;
type ExitCb = (e: { sessionId: string; exitCode: number | null }) => void;

// Minimal runtime wiring: one workspace whose state maps process `p1` to the
// terminal session under test, so `findProcessByTerminalSessionId` resolves and
// the onOutput handler runs its full record/preview path.
function makeOptions(overrides?: {
	agentDetected?: boolean;
	mcpReportingActive?: boolean;
}): Options {
	const process = {
		id: "p1",
		worktreeId: "wt1",
		terminalSessionId: TERM_ID,
		agentDetected: overrides?.agentDetected ?? false,
	};
	return {
		appWorkspacesRef: {
			current: {
				activeWorkspaceId: "ws1",
				workspaceOrder: ["ws1"],
				workspacesById: {
					ws1: {
						workspaceId: "ws1",
						worktrees: [],
						workspaceState: {
							selectedWorktreeId: "wt1",
							commandPresets: [],
							processSessionsById: { p1: process },
							sessionsByWorktreeId: {
								wt1: {
									// `floatingShellIds` is required by `isFloatingShell`
									// (used on the onExit path exercised by the replay
									// tests below); keep it present even though this
									// harness only cares about `mcpReportingActive`.
									floatingShellIds: [],
									mcpReportingActive: overrides?.mcpReportingActive ?? false,
								},
							},
							nextAdHocNumberByWorktreeId: {},
						},
					},
				},
			},
		},
		inactiveWorkspaceStatesRef: { current: new Map() },
		dispatch: vi.fn(),
		dispatchAppWorkspaces: vi.fn(),
		getVisibleProcessIds: () => [],
		getActiveWorktreeId: () => "wt1",
	} as unknown as Options;
}

// Render the hook and return the PTY event handlers it subscribed, so a test can
// drive output/exit events directly through the real onOutput/onExit logic.
async function captureHandlers(overrides?: {
	agentDetected?: boolean;
	mcpReportingActive?: boolean;
}): Promise<{ onOutput: OutputCb; onExit: ExitCb; options: Options }> {
	const { terminals } = await import("../../../src/lib/desktop-client");
	const captured: { onOutput?: OutputCb; onExit?: ExitCb } = {};
	vi.mocked(terminals.onOutput).mockImplementation((cb) => {
		captured.onOutput = cb as OutputCb;
		return vi.fn();
	});
	vi.mocked(terminals.onExit).mockImplementation((cb) => {
		captured.onExit = cb as ExitCb;
		return vi.fn();
	});
	const options = makeOptions(overrides);
	renderHook(() => useTerminalRuntime(options));
	if (!captured.onOutput || !captured.onExit) {
		throw new Error("terminal event handlers were not captured");
	}
	return { onOutput: captured.onOutput, onExit: captured.onExit, options };
}

// Extracts the `session/recordProcessOutput` action dispatched by the onOutput
// handler. The harness's owner workspace ("ws1") equals `activeWorkspaceId`, so
// `applyActionForOwner` calls `dispatch(action)` directly.
function recordedOutputAction(
	options: Options,
): { attentionState: string; agentReason: unknown } | undefined {
	return vi
		.mocked(options.dispatch)
		.mock.calls.map((c) => c[0])
		.find(
			(a) => (a as { type?: string })?.type === "session/recordProcessOutput",
		) as { attentionState: string; agentReason: unknown } | undefined;
}

describe("useTerminalRuntime registry feed", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("output for a known process is written to the registry", async () => {
		const { onOutput } = await captureHandlers();

		act(() => {
			onOutput({ sessionId: TERM_ID, data: "MARKER_LINE\n" });
		});

		expect(terminalRegistry.write).toHaveBeenCalledWith(
			TERM_ID,
			"MARKER_LINE\n",
		);
	});

	it("output for an unknown session is not written", async () => {
		const { onOutput } = await captureHandlers();

		act(() => {
			onOutput({ sessionId: "unknown-session", data: "x" });
		});

		expect(terminalRegistry.write).not.toHaveBeenCalled();
	});

	it("exit of a slotted process does not release", async () => {
		const { onOutput, onExit } = await captureHandlers();

		act(() => {
			onOutput({ sessionId: TERM_ID, data: "output\n" });
			onExit({ sessionId: TERM_ID, exitCode: 0 });
		});

		expect(terminalRegistry.release).not.toHaveBeenCalled();
	});

	it("error of a slotted process does not release", async () => {
		const { terminals } = await import("../../../src/lib/desktop-client");
		let onError: ((e: { sessionId: string }) => void) | undefined;
		vi.mocked(terminals.onError).mockImplementationOnce((cb) => {
			onError = cb as typeof onError;
			return vi.fn();
		});
		await captureHandlers();

		act(() => {
			onError?.({ sessionId: TERM_ID });
		});

		expect(onError).toBeDefined();
		expect(terminalRegistry.release).not.toHaveBeenCalled();
	});
});

describe("self-reporting mode gating (spec §5, D4)", () => {
	it("mutes classifier and legacy patterns for agent processes while flag is set", async () => {
		const { onOutput, options } = await captureHandlers({
			agentDetected: true,
			mcpReportingActive: true,
		});
		const { diagnostics } = await import("../../../src/lib/desktop-client");
		vi.mocked(diagnostics.logAttentionEvent).mockClear();

		act(() => {
			onOutput({ sessionId: TERM_ID, data: "Continue? (y/n)\n" });
		});

		const dispatched = recordedOutputAction(options);
		expect(dispatched?.attentionState).toBe("activity");
		expect(dispatched?.agentReason ?? null).toBeNull();
		expect(diagnostics.logAttentionEvent).not.toHaveBeenCalled();
	});

	it("keeps legacy patterns for non-agent shells even while flag is set", async () => {
		const { onOutput, options } = await captureHandlers({
			agentDetected: false,
			mcpReportingActive: true,
		});
		act(() => {
			onOutput({ sessionId: TERM_ID, data: "error: build failed\n" });
		});
		expect(recordedOutputAction(options)?.attentionState).toBe(
			"actionRequired",
		);
	});
});

describe("attention detector gating (spec 2026-12-25 §5)", () => {
	type VerdictCb = (e: {
		terminalSessionId: string;
		adapterId: string;
		hadTurn: boolean;
		verdict: {
			state: "working" | "waiting" | "done" | "failed" | "unknown";
			since: number;
			source: "hook" | "screen" | "transcript" | "lifecycle" | "none";
			rule: string;
			detail: string | null;
		};
	}) => void;

	let emitVerdict: VerdictCb | undefined;

	beforeEach(() => {
		vi.clearAllMocks();
		emitVerdict = undefined;
		(window as never as Record<string, unknown>).phingoo = {
			attention: {
				onVerdict: (cb: VerdictCb) => {
					emitVerdict = cb;
					return () => {};
				},
				onFocusSession: () => () => {},
				syncContext: () => {},
			},
		};
	});

	const verdict = (
		state: "working" | "waiting" | "done" | "failed" | "unknown",
		detail: string | null = null,
		source: "screen" | "lifecycle" | "none" = "screen",
	) => ({
		terminalSessionId: TERM_ID,
		adapterId: "claude",
		hadTurn: true,
		verdict: { state, since: 1, source, rule: "claude.dialog", detail },
	});

	const lastAction = (options: Options, type: string) =>
		vi
			.mocked(options.dispatch)
			.mock.calls.map((c) => c[0] as { type?: string })
			.filter((a) => a?.type === type)
			.at(-1) as Record<string, unknown> | undefined;

	it("dispatches a detector verdict as a `detector` reason pinned to its session", async () => {
		const { options } = await captureHandlers({ agentDetected: true });
		act(() => emitVerdict?.(verdict("waiting", "Do you want to proceed?")));
		expect(lastAction(options, "session/reportDetectorVerdict")).toMatchObject({
			worktreeId: "wt1",
			processId: "p1",
			onlyIfTerminalSessionId: TERM_ID,
			reason: {
				source: "detector",
				state: "waiting",
				summary: "Do you want to proceed?",
			},
		});
	});

	it("runs the legacy classifier until the detector produces a verdict, then never", async () => {
		const { onOutput, options } = await captureHandlers({
			agentDetected: true,
		});
		const { diagnostics } = await import("../../../src/lib/desktop-client");

		act(() => onOutput({ sessionId: TERM_ID, data: "Continue? (y/n)\n" }));
		expect(recordedOutputAction(options)?.agentReason).toMatchObject({
			source: "terminal",
			state: "waiting",
		});
		expect(diagnostics.logAttentionEvent).toHaveBeenCalledTimes(1);

		act(() => emitVerdict?.(verdict("working")));
		vi.mocked(options.dispatch).mockClear();
		vi.mocked(diagnostics.logAttentionEvent).mockClear();
		act(() =>
			onOutput({ sessionId: TERM_ID, data: "error: Continue? (y/n)\n" }),
		);
		const action = lastAction(options, "session/recordProcessOutput");
		expect(action?.agentReason ?? null).toBeNull();
		expect(action?.attentionState).toBe("activity");
		expect(diagnostics.logAttentionEvent).not.toHaveBeenCalled();
	});

	it("falls back to the legacy classifier when the detector withdraws (unknown)", async () => {
		const { onOutput, options } = await captureHandlers({
			agentDetected: true,
		});
		act(() => emitVerdict?.(verdict("working")));
		act(() => emitVerdict?.(verdict("unknown", null, "none")));
		expect(
			lastAction(options, "session/reportDetectorVerdict")?.reason,
		).toBeNull();
		act(() => onOutput({ sessionId: TERM_ID, data: "Continue? (y/n)\n" }));
		expect(
			lastAction(options, "session/recordProcessOutput")?.agentReason,
		).toMatchObject({ source: "terminal", state: "waiting" });
	});

	it("keeps the legacy patterns for plain shells", async () => {
		const { onOutput, options } = await captureHandlers({
			agentDetected: false,
		});
		act(() => onOutput({ sessionId: TERM_ID, data: "error: build failed\n" }));
		expect(
			lastAction(options, "session/recordProcessOutput")?.attentionState,
		).toBe("actionRequired");
	});

	it("withdraws the detector reason on a pty exit verdict", async () => {
		const { options } = await captureHandlers({ agentDetected: true });
		act(() => emitVerdict?.(verdict("waiting")));
		act(() =>
			emitVerdict?.(verdict("failed", "exited with code 1", "lifecycle")),
		);
		expect(
			lastAction(options, "session/reportDetectorVerdict")?.reason,
		).toBeNull();
	});

	it("ignores a verdict for a terminal session no process owns", async () => {
		const { options } = await captureHandlers({ agentDetected: true });
		act(() =>
			emitVerdict?.({ ...verdict("waiting"), terminalSessionId: "nobody" }),
		);
		expect(
			lastAction(options, "session/reportDetectorVerdict"),
		).toBeUndefined();
	});
});
