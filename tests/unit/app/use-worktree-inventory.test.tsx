import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useActiveWorkspace } from "../../../src/app/hooks/use-active-workspace";
import { useWorktreeInventory } from "../../../src/app/hooks/use-worktree-inventory";
import {
	createWorkspaceState,
	workspaceReducer,
} from "../../../src/features/workspace/logic/workspace-state";
import type { Worktree } from "../../../shared/models/worktree";

const listWorktrees = vi.hoisted(() => vi.fn());
vi.mock("../../../src/lib/desktop-client", () => ({
	repository: { listWorktrees },
}));

const A = "workspace:a";
const B = "workspace:b";

const worktree = (id: string, isMain = false): Worktree => ({
	id,
	repositoryId: "repo",
	branchName: id,
	path: id,
	label: id,
	isMain,
});

const A_TREES = [worktree("/a", true), worktree("/a/gone")];
const B_TREES = [worktree("/b", true), worktree("/b/supervisor")];

/** Every worktree has one slotted terminal and one floating shell. */
function stateOf(worktrees: Worktree[]) {
	return worktrees.reduce((state, { id }) => {
		const process = (kind: string) => ({
			id: `p:${kind}:${id}`,
			workspaceId: "ws",
			worktreeId: id,
			terminalSessionId: `t:${kind}:${id}`,
			label: "zsh",
			command: null,
			status: "running" as const,
			origin: "adHoc" as const,
			pinned: false,
			exitCode: null,
			lastActivityAt: null,
			presetId: null,
			attentionState: "idle" as const,
		});
		const registered = workspaceReducer(state, {
			type: "session/registerProcess",
			worktreeId: id,
			process: process("slot"),
		} as never);
		return workspaceReducer(registered, {
			type: "session/registerFloatingShell",
			worktreeId: id,
			process: process("float"),
		} as never);
	}, createWorkspaceState(worktrees));
}

function setup() {
	const stopSession = vi.fn(async (_id: string) => {});
	const removeSession = vi.fn();
	const hook = renderHook(() => {
		const workspaces = useActiveWorkspace();
		const refresh = useWorktreeInventory({
			...workspaces,
			stopSession,
			removeSession,
		});
		return { workspaces, refresh };
	});
	const now = () => hook.result.current;
	act(() => {
		for (const [workspaceId, worktrees] of [
			[A, A_TREES],
			[B, B_TREES],
		] as const) {
			now().workspaces.dispatchAppWorkspaces({
				type: "workspace/register",
				workspace: {
					workspaceId,
					repository: {
						id: workspaceId,
						name: workspaceId,
						rootPath: worktrees[0].path,
						repoId: null,
					},
					worktrees,
					workspaceState: stateOf(worktrees),
					persistedSnapshot: null,
					hydrationState: workspaceId === A ? "active" : "inactiveLive",
					loadError: null,
				},
			});
		}
	});

	/** As `activateWorkspace` does it for a loaded workspace. */
	const select = (workspaceId: string) => {
		const { workspaces } = now();
		workspaces.prevActiveWorkspaceIdRef.current = workspaceId;
		workspaces.activeWorkspaceStateRef.current =
			workspaces.appWorkspacesRef.current.workspacesById[
				workspaceId
			].workspaceState!;
		workspaces.dispatchAppWorkspaces({ type: "workspace/select", workspaceId });
	};
	const stored = (workspaceId: string) =>
		now().workspaces.appWorkspaces.workspacesById[workspaceId];
	return { now, select, stored, stopSession, removeSession };
}

/** A list read that is answered by hand. */
function heldList() {
	let answer!: (worktrees: Worktree[]) => void;
	listWorktrees.mockReturnValueOnce(
		new Promise<Worktree[]>((resolve) => {
			answer = resolve;
		}),
	);
	return (worktrees: Worktree[]) => answer(worktrees);
}

const byKind = (worktreeId: string) => [
	`t:slot:${worktreeId}`,
	`t:float:${worktreeId}`,
];

beforeEach(() => {
	listWorktrees.mockReset();
});

describe("useWorktreeInventory", () => {
	it("stops the terminals of worktrees that are gone and shows new ones", async () => {
		const app = setup();
		listWorktrees.mockResolvedValue([A_TREES[0], worktree("/a/new")]);

		await act(() => app.now().refresh());

		expect(listWorktrees).toHaveBeenCalledWith(A);
		for (const spy of [app.stopSession, app.removeSession]) {
			expect(spy.mock.calls.flat()).toEqual(byKind("/a/gone"));
		}
		expect(app.stored(A).worktrees.map(({ id }) => id)).toEqual([
			"/a",
			"/a/new",
		]);
		const state = app.stored(A).workspaceState!;
		expect(Object.keys(state.sessionsByWorktreeId)).toEqual(["/a", "/a/new"]);
		expect(app.now().workspaces.activeWorkspaceStateRef.current).toEqual(state);
	});

	it("leaves the terminals of a removed worktree to the caller that names it", async () => {
		const app = setup();
		listWorktrees.mockResolvedValue([A_TREES[0]]);
		await act(() =>
			app.now().refresh({ skipRuntimeCleanupWorktreeIds: ["/a/gone"] }),
		);
		expect(app.stopSession).not.toHaveBeenCalled();
		expect(app.stored(A).worktrees).toHaveLength(1);
	});

	it("selects the preferred worktree", async () => {
		const app = setup();
		listWorktrees.mockResolvedValue([...A_TREES, worktree("/a/new")]);
		await act(() =>
			app.now().refresh({ preferredSelectedWorktreeId: "/a/new" }),
		);
		expect(app.stored(A).workspaceState!.selectedWorktreeId).toBe("/a/new");
	});

	it.each([
		["after the switch has rendered", true],
		["before the switch has rendered", false],
	])(
		"a late answer for the workspace that was left does not touch the selected one (%s)",
		async (_name, rendered) => {
			const app = setup();
			const answer = heldList();
			let done!: Promise<void>;
			act(() => {
				done = app.now().refresh({ preferredSelectedWorktreeId: "/a/new" });
			});
			const before = app.stored(B);

			if (rendered) act(() => app.select(B));
			await act(async () => {
				if (!rendered) app.select(B);
				answer([A_TREES[0], worktree("/a/new")]);
				await done;
			});

			expect(app.stopSession.mock.calls.flat()).toEqual(byKind("/a/gone"));
			expect(app.removeSession.mock.calls.flat()).toEqual(byKind("/a/gone"));
			expect(app.stored(B)).toEqual({ ...before, hydrationState: "active" });
			expect(app.now().workspaces.activeWorkspaceStateRef.current).toBe(
				app.stored(B).workspaceState,
			);
			expect(app.stored(A).worktrees.map(({ id }) => id)).toEqual([
				"/a",
				"/a/new",
			]);
			expect(
				Object.keys(app.stored(A).workspaceState!.sessionsByWorktreeId),
			).toEqual(["/a", "/a/new"]);
			expect(app.stored(A).hydrationState).toBe("inactiveLive");
			expect(app.now().workspaces.appWorkspaces.activeWorkspaceId).toBe(B);
		},
	);

	it("a switch while a terminal is being stopped does not redirect the rest", async () => {
		const app = setup();
		listWorktrees.mockResolvedValue([A_TREES[0]]);
		app.stopSession.mockImplementationOnce(async () => app.select(B));

		await act(() => app.now().refresh());

		expect(app.removeSession.mock.calls.flat()).toEqual(byKind("/a/gone"));
		expect(app.stored(A).worktrees).toHaveLength(1);
		expect(app.stored(B).worktrees).toBe(B_TREES);
		expect(app.now().workspaces.activeWorkspaceStateRef.current).toBe(
			app.stored(B).workspaceState,
		);
	});

	it("later output of the workspace that was left keeps the new worktree", async () => {
		const app = setup();
		const answer = heldList();
		let done!: Promise<void>;
		act(() => {
			done = app.now().refresh();
		});
		act(() => app.select(B));
		const note = (text: string) =>
			app.now().workspaces.createScopedWorkspaceDispatch(A)({
				type: "session/setNote",
				worktreeId: "/a",
				note: text,
			});
		act(() => note("before the answer"));
		await act(async () => {
			answer([A_TREES[0], worktree("/a/new")]);
			await done;
		});
		act(() => note("after it"));

		const sessions = app.stored(A).workspaceState!.sessionsByWorktreeId;
		expect(Object.keys(sessions)).toEqual(["/a", "/a/new"]);
		expect(sessions["/a"].note).toBe("after it");
	});

	it("a workspace removed meanwhile does not come back", async () => {
		const app = setup();
		const answer = heldList();
		let done!: Promise<void>;
		act(() => {
			done = app.now().refresh();
		});
		act(() =>
			app.now().workspaces.dispatchAppWorkspaces({
				type: "workspace/remove",
				workspaceId: A,
			}),
		);
		await act(async () => {
			answer(A_TREES);
			await done;
		});
		expect(app.stored(A)).toBeUndefined();
	});
});
