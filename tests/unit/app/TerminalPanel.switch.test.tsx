import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalPanel } from "../../../src/app/components/TerminalPanel";
import { DEFAULT_PERSISTED_SETTINGS } from "../../../shared/models/persisted-settings";

const { resizeMock, fits, measureRuns, makeHandle, noWatch, terms } =
	vi.hoisted(() => {
		const noWatch = { chip: null, pleat: null };
		const terms: Record<string, { cols: number }> = {};
		const fits: Record<string, ReturnType<typeof vi.fn>> = {};
		const measureRuns: Record<string, Array<() => void>> = {};
		const makeHandle = (sessionId: string, container: HTMLElement) => {
			fits[sessionId] ??= vi.fn();
			measureRuns[sessionId] ??= [];
			const element = document.createElement("div");
			container.appendChild(element);
			const term = {
				cols: 80,
				rows: 24,
				element,
				buffer: { active: { viewportY: 0, baseY: 0, cursorY: 0 } },
				options: {},
				onTitleChange: () => ({ dispose: () => {} }),
				attachCustomKeyEventHandler: () => {},
				focus: () => {},
				scrollToBottom: () => {},
				_core: { viewport: { reset: () => {} } },
			};
			terms[sessionId] = term;
			return {
				token: Symbol(sessionId),
				sessionId,
				term,
				fitAddon: {
					fit: fits[sessionId],
					proposeDimensions: () => ({ cols: 80, rows: 24 }),
				},
				lastTitle: null,
				ensureSearchAddon: () => ({}),
				whenMeasured: (run: () => void) => {
					measureRuns[sessionId].push(run);
					return () => {};
				},
			};
		};
		return {
			resizeMock: vi.fn(() => Promise.resolve()),
			fits,
			measureRuns,
			makeHandle,
			noWatch,
			terms,
		};
	});

vi.mock("../../../src/lib/desktop-client", () => ({
	terminals: {
		sendInput: vi.fn(() => Promise.resolve()),
		resize: resizeMock,
		onOutput: vi.fn(() => vi.fn()),
		notifyBlur: vi.fn(() => Promise.resolve()),
	},
	diagnostics: { logShellEvent: vi.fn(() => Promise.resolve()) },
	files: { getPathForFile: vi.fn() },
}));

vi.mock("../../../src/features/terminals/logic/terminal-registry", () => ({
	TERMINAL_FONT_FAMILY: "Phingoo Terminal Powerline",
	terminalRegistry: {
		attach: (sessionId: string, container: HTMLElement) =>
			makeHandle(sessionId, container),
		detach: () => {},
		isCurrent: () => true,
		getWatch: () => noWatch,
		subscribeWatch: () => () => {},
		readPleatBytes: () => "",
		dismissPleat: () => {},
	},
}));

vi.mock("../../../src/app/hooks/use-settings", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useSettings: () => ({
		settings: DEFAULT_PERSISTED_SETTINGS,
		update: vi.fn(),
	}),
}));

class ResizeObserverMock {
	observe() {}
	disconnect() {}
}

function proc(id: string) {
	return {
		id,
		workspaceId: "ws1",
		worktreeId: "wt1",
		terminalSessionId: `t-${id}`,
		origin: "adHoc",
		label: id,
		status: "running",
		attentionState: "idle",
		provider: null,
	};
}

function panel(active: string, companion: boolean) {
	return (
		<TerminalPanel
			terminalTheme={{}}
			workspaceState={
				{
					selectedWorktreeId: "wt1",
					processSessionsById: { a: proc("a"), b: proc("b") },
				} as never
			}
			activeWorktree={{ id: "wt1", path: "/wt1" } as never}
			activeSession={{ activeProcessSessionId: active } as never}
			sessions={
				["a", "b"].map((id) => ({
					id: `t-${id}`,
					worktreeId: "wt1",
					status: "running",
				})) as never
			}
			layoutId="2-v"
			slotProcessIds={["a", "b"]}
			terminalFocusSignal={0}
			dispatch={vi.fn()}
			selectActiveProcess={vi.fn()}
			onCloseSlot={vi.fn()}
			onRestartSlot={vi.fn()}
			onPromoteSlot={vi.fn()}
			onStartShellInSlot={vi.fn()}
			agentProviders={[]}
			onLaunchAgentInSlot={vi.fn()}
			findProcessByTerminalSessionId={() => null}
			companion={companion}
		/>
	);
}

describe("TerminalPanel tab switching", () => {
	beforeEach(() => {
		for (const key of Object.keys(fits)) delete fits[key];
		for (const key of Object.keys(measureRuns)) delete measureRuns[key];
		resizeMock.mockClear();
		vi.stubGlobal("ResizeObserver", ResizeObserverMock);
	});

	it("switching tabs fits only the newly shown pane", () => {
		const { rerender } = render(panel("a", false));
		for (const id of ["t-a", "t-b"]) {
			for (const run of measureRuns[id]) act(() => run());
		}
		rerender(panel("a", true));
		expect(fits["t-a"]).toHaveBeenCalledTimes(2);

		fits["t-a"].mockClear();
		fits["t-b"].mockClear();
		resizeMock.mockClear();

		// The parent re-renders with the new active process once a tab is selected.
		fireEvent.click(screen.getAllByRole("tab")[1]);
		rerender(panel("b", true));
		for (const run of measureRuns["t-b"]) act(() => run());

		expect(fits["t-a"]).not.toHaveBeenCalled();
		expect(fits["t-b"]).toHaveBeenCalledTimes(1);
		const resized = resizeMock.mock.calls as unknown as string[][];
		expect(resized.filter(([id]) => id === "t-a")).toHaveLength(0);
		expect(resized.filter(([id]) => id === "t-b")).toHaveLength(1);
	});

	function runMeasures() {
		for (const id of ["t-a", "t-b"]) {
			for (const run of measureRuns[id]) act(() => run());
		}
	}
	const resizesFor = (id: string) =>
		(resizeMock.mock.calls as unknown as string[][]).filter(
			([sessionId]) => sessionId === id,
		).length;
	function clearCounts() {
		fits["t-a"].mockClear();
		fits["t-b"].mockClear();
		resizeMock.mockClear();
	}
	function setBox(slot: number, width: number, height: number) {
		const viewport = document.querySelector(
			`[data-testid="slot-${slot}"] .shell-terminal-pane__viewport`,
		)!;
		Object.defineProperty(viewport, "clientWidth", {
			configurable: true,
			value: width,
		});
		Object.defineProperty(viewport, "clientHeight", {
			configurable: true,
			value: height,
		});
	}

	it("an active-slot change in the grid after a transition changes no signal and sends nothing", () => {
		const { rerender } = render(panel("a", false));
		runMeasures();
		rerender(panel("a", true));
		rerender(panel("a", false));
		clearCounts();

		rerender(panel("b", false));
		rerender(panel("a", false));

		expect(fits["t-a"]).not.toHaveBeenCalled();
		expect(fits["t-b"]).not.toHaveBeenCalled();
		expect(resizeMock).not.toHaveBeenCalled();
	});

	it("closing the viewer fits and sends once for the shown pane and nothing for the formerly hidden one", () => {
		const { rerender } = render(panel("a", false));
		runMeasures();
		rerender(panel("a", true));
		runMeasures();
		clearCounts();

		rerender(panel("a", false));
		runMeasures();

		expect(fits["t-a"]).toHaveBeenCalledTimes(1);
		expect(resizesFor("t-a")).toBe(1);
		expect(fits["t-b"]).not.toHaveBeenCalled();
		expect(resizesFor("t-b")).toBe(0);
	});

	it("a formerly hidden pane whose box changed while hidden fits once and sends once", () => {
		const { rerender } = render(panel("a", false));
		runMeasures();
		rerender(panel("a", true));
		runMeasures();
		clearCounts();
		setBox(1, 1000, 500);
		fits["t-b"].mockImplementation(() => {
			terms["t-b"].cols = 120;
		});

		rerender(panel("a", false));
		runMeasures();

		expect(fits["t-b"]).toHaveBeenCalledTimes(1);
		expect(resizesFor("t-b")).toBe(1);
	});

	it("selecting a tab with companion on from mount fits and sends once for the new pane only", () => {
		const { rerender } = render(panel("a", true));
		runMeasures();
		clearCounts();

		fireEvent.click(screen.getAllByRole("tab")[1]);
		rerender(panel("b", true));
		runMeasures();

		expect(fits["t-b"]).toHaveBeenCalledTimes(1);
		expect(resizesFor("t-b")).toBe(1);
		expect(fits["t-a"]).not.toHaveBeenCalled();
		expect(resizesFor("t-a")).toBe(0);
	});
});
