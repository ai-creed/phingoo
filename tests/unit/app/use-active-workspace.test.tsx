import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useActiveWorkspace } from "../../../src/app/hooks/use-active-workspace";
import { useTerminalRuntime } from "../../../src/app/hooks/use-terminal-runtime";
import { useWorkspaceLifecycle } from "../../../src/app/hooks/use-workspace-lifecycle";
import {
	createWorkspaceState,
	workspaceReducer,
} from "../../../src/features/workspace/logic/workspace-state";
import type { ProcessSession } from "../../../shared/models/process-session";
import type { Worktree } from "../../../shared/models/worktree";
import { lifecycleOptions } from "../helpers/workspace-lifecycle-options";

const terminalEvents = vi.hoisted(() => ({
	output: (_event: { sessionId: string; data: string }) => {},
}));

vi.mock("../../../src/lib/desktop-client", () => ({
	terminals: {
		onOutput: (cb: typeof terminalEvents.output) => {
			terminalEvents.output = cb;
			return () => {};
		},
		onExit: () => () => {},
		onState: () => () => {},
		onError: () => () => {},
	},
}));

vi.mock("../../../src/features/terminals/logic/terminal-registry", () => ({
	terminalRegistry: { start: () => {}, write: () => {} },
}));

type Id = "A" | "B";
const IDS: Id[] = ["A", "B"];

/** Selects a workspace, types a note in the selected one, or reaches B from outside. */
const EVENTS = ["to A", "to B", "note", "report", "output"] as const;
type Event = (typeof EVENTS)[number];

function registration(id: Id) {
	const worktrees: Worktree[] = [
		{
			id: `/${id}`,
			repositoryId: id,
			branchName: "main",
			path: `/${id}`,
			label: "main",
			isMain: true,
		},
	];
	const process: ProcessSession = {
		id: `p${id}`,
		workspaceId: id,
		worktreeId: `/${id}`,
		terminalSessionId: `t${id}`,
		origin: "adHoc",
		presetId: null,
		label: "zsh",
		command: null,
		status: "running",
		lastActivityAt: null,
		lastOutputPreview: null,
		exitCode: null,
		pinned: false,
		attentionState: "idle",
		agentAttentionReasons: {},
		agentAttentionClearedAt: null,
		agentDetected: false,
		provider: null,
		resumeCommand: null,
		resumePending: false,
	};
	return {
		type: "workspace/register" as const,
		workspace: {
			workspaceId: id,
			repository: { id, name: id, rootPath: `/${id}`, repoId: null },
			worktrees,
			workspaceState: workspaceReducer(createWorkspaceState(worktrees), {
				type: "session/registerProcess",
				worktreeId: `/${id}`,
				process,
			}),
			persistedSnapshot: null,
			hydrationState: "active" as const,
			loadError: null,
		},
	};
}

/**
 * Plays the events on two loaded workspaces, A selected. Each is rendered
 * before the next, but for the one at `unrendered`. Returns what the
 * workspaces hold and what was written last.
 */
function play(events: readonly Event[], unrendered = -1) {
	const { result, unmount } = renderHook(() => {
		const workspaces = useActiveWorkspace();
		useTerminalRuntime({
			...workspaces,
			getVisibleProcessIds: () => [],
			getActiveWorktreeId: () => null,
		});
		const lifecycle = useWorkspaceLifecycle(lifecycleOptions(workspaces));
		return { workspaces, lifecycle };
	});
	act(() => {
		for (const id of IDS) {
			result.current.workspaces.dispatchAppWorkspaces(registration(id));
		}
	});

	const nothing = { note: "", report: undefined, output: null };
	const written: Record<Id, Record<string, unknown>> = {
		A: { ...nothing },
		B: { ...nothing },
	};
	let selected: Id = "A";
	const fire = (event: Event, index: number) => {
		const { workspaces, lifecycle } = result.current;
		const text = `${event} ${index}`;
		if (event === "to A" || event === "to B") {
			selected = event === "to A" ? "A" : "B";
			void lifecycle.activateWorkspace(selected);
		} else if (event === "note") {
			written[selected].note = text;
			workspaces.dispatch({
				type: "session/setNote",
				worktreeId: `/${selected}`,
				note: text,
			});
		} else if (event === "report") {
			written.B.report = text;
			workspaces.createScopedWorkspaceDispatch("B")({
				type: "session/reportAgentAttention",
				worktreeId: "/B",
				reason: {
					state: "waiting",
					source: "workflow",
					summary: text,
					nextAction: null,
					reportedAt: index,
				},
			});
		} else {
			written.B.output = text;
			terminalEvents.output({ sessionId: "tB", data: `${text}\n` });
		}
	};
	for (let index = 0; index < events.length; index++) {
		act(() => {
			fire(events[index], index);
			if (index === unrendered && index + 1 < events.length) {
				index++;
				fire(events[index], index);
			}
		});
	}

	const { workspacesById, activeWorkspaceId } =
		result.current.workspaces.appWorkspaces;
	const heldBy = (id: Id) => {
		const state = workspacesById[id].workspaceState!;
		const session = state.sessionsByWorktreeId[`/${id}`];
		return {
			note: session?.note,
			report: session?.agentAttentionReasons.workflow?.summary,
			output: state.processSessionsById[`p${id}`]?.lastOutputPreview,
		};
	};
	unmount();
	return {
		held: { A: heldBy("A"), B: heldBy("B"), selected: activeWorkspaceId },
		written: { ...written, selected },
	};
}

describe("writes into two workspaces", () => {
	it.each<[string, Event[], number]>([
		[
			"a workspace is reported on before it is opened and after it is left",
			["report", "to B", "note", "to A", "report"],
			-1,
		],
		[
			"its terminal prints before it is opened and after it is left",
			["output", "to B", "note", "to A", "output"],
			-1,
		],
		[
			"it is reported on before the way out of it has rendered",
			["to B", "note", "to A", "report"],
			2,
		],
	])("a note stays when %s", (_name, events, unrendered) => {
		const { held, written } = play(events, unrendered);
		expect(held).toEqual(written);
	});

	it("the last write of each kind stays, in every order", () => {
		const sequences = (length: number): Event[][] =>
			length === 0
				? [["report"]]
				: sequences(length - 1).flatMap((before) =>
						EVENTS.map((event) => [...before, event]),
					);
		const wrong: string[] = [];
		let played = 0;
		for (const events of sequences(4)) {
			if (!events.includes("to B")) continue;
			for (const unrendered of [-1, 0, 1, 2, 3]) {
				const { held, written } = play(events, unrendered);
				played++;
				if (JSON.stringify(held) !== JSON.stringify(written)) {
					wrong.push(
						events
							.map((event, i) => (i === unrendered ? `${event} +` : event))
							.join(", "),
					);
				}
			}
		}
		expect(played).toBeGreaterThan(1500);
		expect(wrong.length, wrong.slice(0, 8).join("\n")).toBe(0);
	});
});
