import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { useActiveWorkspace } from "../../../src/app/hooks/use-active-workspace";
import { usePendingRestores } from "../../../src/app/hooks/use-pending-restores";
import { useWorkspaceLifecycle } from "../../../src/app/hooks/use-workspace-lifecycle";
import { useWorktreeSelection } from "../../../src/app/hooks/use-worktree-selection";
import type { AppWorkspace } from "../../../shared/models/app-workspace";
import type { WorkspaceSnapshot } from "../../../shared/models/persisted-workspace-state";
import type { Worktree } from "../../../shared/models/worktree";
import {
	dormantWorkspace,
	loadedWorkspace,
	nextSavedNote,
	repo,
	savedWithTerminals,
	worktree,
} from "../helpers/saved-workspace";
import { lifecycleOptions } from "../helpers/workspace-lifecycle-options";

type Call = {
	by: string;
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
};

/** Every call waits until a test answers it, by whoever made it. */
const backend = vi.hoisted(() => ({
	by: "",
	opens: [] as Call[],
	lists: [] as Call[],
	creates: [] as (() => void)[],
	created: [] as string[],
	rebaseWorktreeIds: vi.fn(async (_mapping: Record<string, string>) => ({})),
}));

vi.mock("../../../src/lib/desktop-client", () => {
	const held = (calls: Call[]) => () =>
		new Promise((resolve, reject) => {
			calls.push({ by: backend.by, resolve, reject });
		});
	return {
		workspace: { openRepository: held(backend.opens) },
		repository: { listWorktrees: held(backend.lists) },
		terminals: { list: async () => [] },
		reviewComments: { rebaseWorktreeIds: backend.rebaseWorktreeIds },
		diagnostics: { logShellEvent: async () => {} },
	};
});

const A = "workspace:repoA";
const B = "workspace:repoB";
const C = "workspace:repoC";
const MAIN_A = "/repos/repoA";
const MAIN_B = "/repos/repoB";
const FEATURE_B = "/repos/repoB/.worktrees/feature";
const MOVED_B = "/moved/repoB";
const MOVED_FEATURE_B = "/moved/repoB/.worktrees/feature";
const SAVED_B = savedWithTerminals(B, MAIN_B, [MAIN_B, FEATURE_B], FEATURE_B);

const treesAt = (main: string, feature: string) => [
	worktree(main, true),
	worktree(feature, false),
];
const openedAt = (rootPath: string, workspaceId = B) => ({
	workspaceId,
	repository: repo(rootPath),
});

type Actor = "add" | "second add" | "header" | "row" | "jump" | "background";
type Step =
	| `${Actor} ${"begins" | "opens" | "lists" | "opens not" | "lists not"}`
	| "terminals open";

/** Lets everything run that waits for nothing but promises. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** A is loaded and selected, B is listed as it was saved. */
function setup({
	entries = [dormantWorkspace(SAVED_B)],
	atStartup = null,
}: {
	entries?: AppWorkspace[];
	atStartup?: WorkspaceSnapshot | null;
} = {}) {
	for (const calls of [backend.opens, backend.lists, backend.creates]) {
		calls.length = 0;
	}
	backend.created.length = 0;
	backend.rebaseWorktreeIds.mockClear();
	const setWorkspacePickerOpen = vi.fn();
	const setRestoreWarning = vi.fn();
	const createSession = (
		workspaceId: string,
		worktreeId: string,
		cwd: string,
	) =>
		new Promise<{
			id: string;
			workspaceId: string;
			worktreeId: string;
			cwd: string;
			status: "running";
			exitCode: null;
		}>((resolve) => {
			const id = `t${backend.created.push(cwd)}`;
			const session = { id, workspaceId, worktreeId, cwd };
			backend.creates.push(() =>
				resolve({ ...session, status: "running", exitCode: null }),
			);
		});
	const { result, unmount } = renderHook(() => {
		const workspaces = useActiveWorkspace();
		const restores = usePendingRestores();
		const [savedSnapshot, setSavedSnapshot] = useState(atStartup);
		const lifecycle = useWorkspaceLifecycle(
			lifecycleOptions({
				...workspaces,
				...restores,
				savedSnapshot,
				setSavedSnapshot,
				setWorkspacePickerOpen,
				setRestoreWarning,
				createSession,
			}),
		);
		const selection = useWorktreeSelection({ ...workspaces, ...lifecycle });
		return { workspaces, restores, lifecycle, selection };
	});
	const now = () => result.current;
	act(() => {
		for (const workspace of [
			loadedWorkspace(A, [worktree(MAIN_A, true)]),
			...entries,
		]) {
			now().workspaces.dispatchAppWorkspaces({
				type: "workspace/register",
				workspace,
			});
		}
	});

	const errors: string[] = [];
	const begin = (by: Actor, path: string): Promise<unknown> => {
		const { lifecycle, selection } = now();
		if (by === "header") return lifecycle.activateWorkspace(B);
		if (by === "background") return lifecycle.hydrateWorkspace(B);
		if (by === "jump") return selection.handleSelectMainWorktree(B);
		if (by === "row") {
			return selection.handleSelectSidebarWorktree(B, FEATURE_B);
		}
		return lifecycle.handleLoadPath(path);
	};
	/** `answer` replaces the path of an add, or what the backend finds there. */
	const fire = (step: Step, answer?: unknown) => {
		if (step === "terminals open") {
			for (const open of backend.creates.splice(0)) open();
			return;
		}
		const [, by, does, fails] = step.match(
			/^(.+) (begins|opens|lists)( not)?$/,
		)! as unknown as [string, Actor, string, string?];
		backend.by = by;
		if (does === "begins") {
			begin(by, (answer as string) ?? MAIN_B).catch((error: Error) =>
				errors.push(`${by}: ${error.message}`),
			);
			return;
		}
		const calls = does === "opens" ? backend.opens : backend.lists;
		const at = calls.findIndex((call) => call.by === by);
		if (at < 0) return;
		const [call] = calls.splice(at, 1);
		if (fails) call.reject(new Error("busy"));
		else if (answer) call.resolve(answer);
		else if (does === "opens") call.resolve(openedAt(MAIN_B));
		else call.resolve(treesAt(MAIN_B, FEATURE_B));
	};
	const does = (action: () => unknown) =>
		act(async () => {
			action();
			await settle();
		});
	const entry = (workspaceId = B) =>
		now().workspaces.appWorkspaces.workspacesById[workspaceId];
	const app = {
		fire,
		does,
		errors,
		setWorkspacePickerOpen,
		setRestoreWarning,
		unmount,
		entry,
		active: () => now().workspaces.appWorkspaces.activeWorkspaceId,
		listed: () => now().workspaces.appWorkspaces.workspaceOrder,
		note: (worktreeId: string, workspaceId = B) =>
			entry(workspaceId).workspaceState?.sessionsByWorktreeId[worktreeId]?.note,
		/** The terminal of each of its processes. */
		terminals: (worktreeId: string, workspaceId = B) => {
			const state = entry(workspaceId).workspaceState!;
			return state.sessionsByWorktreeId[worktreeId].processSessionIds.map(
				(id) => state.processSessionsById[id].terminalSessionId,
			);
		},
		savedNote: (worktreeId: string, workspaceId = B) =>
			nextSavedNote(
				entry(workspaceId),
				now().restores.pendingRestoreSessions,
				worktreeId,
			),
		/** Each step is rendered before the next. */
		run: async (...steps: Step[]) => {
			for (const step of steps) await does(() => fire(step));
		},
		type: (worktreeId: string, note: string) =>
			does(() =>
				now().workspaces.dispatch({
					type: "session/setNote",
					worktreeId,
					note,
				}),
			),
		goTo: (workspaceId: string) =>
			does(() => now().lifecycle.activateWorkspace(workspaceId)),
		/** As a refresh of the sidebar does it. */
		relist: (worktrees: Worktree[]) =>
			does(() =>
				now().workspaces.dispatchAppWorkspaces({
					type: "workspace/reconcileWorktrees",
					workspaceId: B,
					worktrees,
				}),
			),
		/** With nothing else going on. */
		add: async (
			path: string,
			{
				opened = openedAt(path),
				worktrees = treesAt(MAIN_B, FEATURE_B),
				by = "add" as "add" | "second add",
			} = {},
		) => {
			await does(() => fire(`${by} begins`, path));
			await does(() => fire(`${by} opens`, opened));
			await does(() => fire(`${by} lists`, worktrees));
			await does(() => fire("terminals open"));
		},
		selectRow: async (worktreeId: string, workspaceId = B) => {
			await does(() =>
				now().selection.handleSelectSidebarWorktree(workspaceId, worktreeId),
			);
			await does(() => fire("terminals open"));
		},
	};
	return app;
}

/** Every way to run two sequences at once. */
function merges<T>(a: T[], b: T[]): T[][] {
	if (!a.length || !b.length) return [[...a, ...b]];
	return [
		...merges(a.slice(1), b).map((rest) => [a[0], ...rest]),
		...merges(a, b.slice(1)).map((rest) => [b[0], ...rest]),
	];
}

const ADD: Step[] = ["add begins", "add opens", "add lists"];
const loaded = (by: Actor): Step[] => [
	`${by} begins`,
	`${by} opens`,
	`${by} lists`,
	"terminals open",
];
const notOpened = (by: Actor): Step[] => [`${by} begins`, `${by} opens not`];
const notListed = (by: Actor): Step[] => [
	`${by} begins`,
	`${by} opens`,
	`${by} lists not`,
];

/**
 * Adds B by its path while it is loaded by other means. Each step is rendered
 * before the next, but for the one at `unrendered`. The operator types a note
 * into the first session of B on the screen if `types`, and goes back to A
 * after that if `leaves`. Returns what is left of B, and what the rule asks for.
 */
async function play(
	steps: Step[],
	{ unrendered = -1, types = false, leaves = false } = {},
) {
	const app = setup();
	const notes: Record<string, string> = {
		[MAIN_B]: `saved ${MAIN_B}`,
		[FEATURE_B]: `saved ${FEATURE_B}`,
	};
	let hasTyped = !types;
	let hasLeft = !leaves;
	const operate = async () => {
		if (app.active() !== B) return;
		const shown = app.entry().workspaceState?.selectedWorktreeId;
		if (!hasTyped && shown) {
			hasTyped = true;
			notes[shown] = "typed";
			await app.type(shown, "typed");
		}
		if (!hasLeft) {
			hasLeft = true;
			await app.goTo(A);
		}
	};
	for (let index = 0; index < steps.length; index++) {
		await act(async () => {
			app.fire(steps[index]);
			await settle();
			if (index === unrendered && index + 1 < steps.length) {
				app.fire(steps[++index]);
				await settle();
			}
		});
		await operate();
	}
	await app.run("terminals open");
	await operate();
	await app.run("terminals open");

	const worktreeIds = [MAIN_B, FEATURE_B];
	const selected = app.entry().workspaceState?.selectedWorktreeId;
	const held = {
		listed: app.listed(),
		active: leaves ? B : app.active(),
		pickerClosed: app.setWorkspacePickerOpen.mock.calls.length,
		selectedIsOpen: !!selected && app.terminals(selected).every(Boolean),
		savedNotes: selected && worktreeIds.map((id) => app.savedNote(id)),
		errors: app.errors.filter((error) => error.startsWith("add")),
	};
	for (const id of worktreeIds) await app.selectRow(id);
	const reopened = {
		notes: worktreeIds.map((id) => app.note(id)),
		terminals: worktreeIds.map(
			(id) => app.terminals(id).filter(Boolean).length,
		),
		created: [...backend.created].sort(),
	};
	app.unmount();
	const wantedNotes = worktreeIds.map((id) => notes[id]);
	return {
		held: { ...held, ...reopened },
		wanted: {
			listed: [A, B],
			active: B,
			pickerClosed: 1,
			selectedIsOpen: true,
			savedNotes: wantedNotes,
			errors: [],
			notes: wantedNotes,
			terminals: [1, 1],
			created: worktreeIds,
		},
	};
}

describe("a listed workspace is added by its path", () => {
	it.each<[string, Step[]]>([
		[
			"a jump loads it while the add lists the worktrees",
			["add begins", "add opens", ...loaded("jump"), "add lists"],
		],
		[
			"the background loads it while the add lists the worktrees",
			["add begins", "add opens", ...loaded("background"), "add lists"],
		],
		[
			"a load by the operator fails while the add opens the repository",
			["add begins", ...notOpened("header"), "add opens", "add lists"],
		],
		["it is on the screen", [...loaded("header"), ...ADD]],
		["nobody else loads it", ADD],
	])("it keeps notes and terminals when %s", async (_name, steps) => {
		const { held, wanted } = await play(steps);
		expect(held).toEqual(wanted);
	});

	it.each<[string, Step[][]]>([
		[
			"the operator opens it",
			[loaded("header"), notOpened("header"), notListed("header")],
		],
		["the operator selects its selected worktree", [loaded("row")]],
		["a jump selects its main worktree", [loaded("jump")]],
		[
			"the background loads it",
			[loaded("background"), notOpened("background"), notListed("background")],
		],
		[
			"the operator opens it after the background has loaded it",
			[[...loaded("background"), "header begins"]],
		],
	])(
		"it keeps notes and opens each terminal once in every order when %s",
		async (_name, loads) => {
			const wrong: string[] = [];
			let played = 0;
			for (const steps of loads.flatMap((load) => merges(ADD, load))) {
				const variants = [
					{ types: true, leaves: true },
					...[-1, ...steps.slice(1).keys()].map((unrendered) => ({
						types: true,
						unrendered,
					})),
				];
				for (const variant of variants) {
					const { held, wanted } = await play(steps, variant);
					played++;
					if (JSON.stringify(held) !== JSON.stringify(wanted)) {
						wrong.push(
							[steps.join(", "), variant, held]
								.map((part) => JSON.stringify(part))
								.join(" "),
						);
					}
				}
			}
			expect(played).toBeGreaterThan(250);
			expect(wrong.length, wrong.slice(0, 4).join("\n")).toBe(0);
		},
		20_000,
	);

	it.each([1, 2])(
		"it is selected in the end although the operator goes elsewhere after step %i",
		async (after) => {
			const app = setup({
				entries: [
					dormantWorkspace(SAVED_B),
					loadedWorkspace(C, [worktree("/repos/repoC", true)]),
				],
			});
			await app.run(...ADD.slice(0, after));
			await app.goTo(C);
			expect(app.active()).toBe(C);

			await app.run(...ADD.slice(after), "terminals open");

			expect(app.active()).toBe(B);
			expect(app.note(FEATURE_B)).toBe(`saved ${FEATURE_B}`);
			expect(app.terminals(FEATURE_B)).toEqual(["t1"]);
		},
	);

	it.each([
		["left again", true],
		["still on the screen", false],
	])(
		"a note typed before its terminals were open stays (the workspace is %s)",
		async (_name, leaves) => {
			const app = setup();
			await app.run(...loaded("background"));
			await app.goTo(B);
			await app.type(FEATURE_B, "typed");
			if (leaves) await app.goTo(A);

			await app.add(MAIN_B);

			expect(app.active()).toBe(B);
			expect(app.note(FEATURE_B)).toBe("typed");
			expect(app.savedNote(FEATURE_B)).toBe("typed");
			expect(app.terminals(FEATURE_B)).toEqual(["t1"]);
		},
	);

	it("a worktree that is gone keeps its saved note, and the one shown instead opens", async () => {
		const app = setup();

		await app.add(MAIN_B, { worktrees: [worktree(MAIN_B, true)] });

		expect(app.savedNote(FEATURE_B)).toBe(`saved ${FEATURE_B}`);
		expect(app.savedNote(MAIN_B)).toBe(`saved ${MAIN_B}`);
		expect(app.terminals(MAIN_B)).toEqual(["t1"]);
	});

	it("sessions open as they were saved after the selected worktree was away", async () => {
		const app = setup();
		await app.run(...loaded("background"));
		await app.relist([worktree(MAIN_B, true)]);

		await app.add(MAIN_B);
		expect(app.note(MAIN_B)).toBe(`saved ${MAIN_B}`);
		expect(app.terminals(MAIN_B)).toEqual(["t1"]);

		await app.relist(treesAt(MAIN_B, FEATURE_B));
		await app.selectRow(FEATURE_B);
		expect(app.note(FEATURE_B)).toBe(`saved ${FEATURE_B}`);
		expect(app.terminals(FEATURE_B)).toEqual(["t2"]);
	});

	it("nothing changes when its worktrees cannot be listed", async () => {
		const app = setup();
		const before = app.entry();

		await app.run(...notListed("add"));

		expect(app.errors).toEqual(["add: busy"]);
		expect(app.entry()).toBe(before);
		expect(app.active()).toBe(A);
		expect(app.setWorkspacePickerOpen).not.toHaveBeenCalled();
	});
});

describe("a listed workspace is added by another path", () => {
	const moved = { worktrees: treesAt(MOVED_B, MOVED_FEATURE_B) };

	it.each<[string, Step[]]>([
		["nobody has tried to load it", []],
		["its saved path no longer opens", notOpened("background")],
	])("its notes and terminals move along when %s", async (_name, steps) => {
		const app = setup();
		await app.run(...steps);

		await app.add(MOVED_B, moved);

		expect(app.active()).toBe(B);
		expect(app.listed()).toEqual([A, B]);
		expect(app.entry()).toMatchObject({
			repository: { rootPath: MOVED_B },
			loadError: null,
		});
		expect(app.savedNote(MOVED_B)).toBe(`saved ${MAIN_B}`);
		await app.selectRow(MOVED_B);
		expect(app.note(MOVED_B)).toBe(`saved ${MAIN_B}`);
		expect(app.note(MOVED_FEATURE_B)).toBe(`saved ${FEATURE_B}`);
		expect(backend.created).toEqual([MOVED_FEATURE_B, MOVED_B]);
		expect(backend.rebaseWorktreeIds.mock.calls).toEqual([
			[{ [MAIN_B]: MOVED_B, [FEATURE_B]: MOVED_FEATURE_B }],
		]);
	});

	it("a linked worktree that git still lists at its old path keeps its id, also for its review comments", async () => {
		const app = setup();

		await app.add(MOVED_B, { worktrees: treesAt(MOVED_B, FEATURE_B) });
		await app.selectRow(MOVED_B);

		expect(app.note(MOVED_B)).toBe(`saved ${MAIN_B}`);
		expect(app.note(FEATURE_B)).toBe(`saved ${FEATURE_B}`);
		expect(backend.rebaseWorktreeIds.mock.calls).toEqual([
			[{ [MAIN_B]: MOVED_B }],
		]);
	});

	it("a load of the saved path that fails during the add changes nothing", async () => {
		const app = setup();
		await app.does(() => app.fire("add begins", MOVED_B));
		await app.run("header begins");
		await app.does(() => app.fire("add opens", openedAt(MOVED_B)));
		await app.run("header opens not");
		await app.does(() => app.fire("add lists", moved.worktrees));
		await app.run("terminals open");

		expect(app.errors).toEqual(["header: busy"]);
		expect(app.active()).toBe(B);
		expect(app.note(MOVED_FEATURE_B)).toBe(`saved ${FEATURE_B}`);
		expect(app.terminals(MOVED_FEATURE_B)).toEqual(["t1"]);
	});

	it.each<Actor>(["header", "background"])(
		"it is built anew from what was saved when it is loaded at the old path (%s)",
		async (by) => {
			const app = setup();
			await app.run(...loaded(by));
			await app.goTo(A);

			await app.add(MOVED_B, moved);

			expect(app.active()).toBe(B);
			expect(app.listed()).toEqual([A, B]);
			expect(app.entry().worktrees).toEqual(moved.worktrees);
			expect(app.note(MOVED_FEATURE_B)).toBe(`saved ${FEATURE_B}`);
			expect(app.terminals(MOVED_FEATURE_B)).toEqual([
				`t${backend.created.length}`,
			]);
			expect(backend.created.at(-1)).toBe(MOVED_FEATURE_B);
			expect(app.savedNote(MOVED_B)).toBe(`saved ${MAIN_B}`);
			expect(app.savedNote(MAIN_B)).toBeUndefined();
		},
	);

	it("worktrees and review comments keep their ids when the path is a link to the same folder", async () => {
		const app = setup();

		await app.add("/link/repoB", { worktrees: [worktree(MAIN_B, true)] });

		expect(app.savedNote(MAIN_B)).toBe(`saved ${MAIN_B}`);
		expect(app.savedNote(FEATURE_B)).toBe(`saved ${FEATURE_B}`);
		expect(backend.rebaseWorktreeIds).not.toHaveBeenCalled();
	});
});

describe("a workspace saved at the folder of a linked worktree", () => {
	// Git names the same repository, and the same worktrees, in both folders.
	const repoId = "one repository";
	const savedAtFeature = savedWithTerminals(
		B,
		FEATURE_B,
		[MAIN_B, FEATURE_B],
		FEATURE_B,
	);
	savedAtFeature.repoId = repoId;
	savedAtFeature.snapshot.repoId = repoId;
	const at = (rootPath: string) => ({
		workspaceId: B,
		repository: { ...repo(rootPath), repoId },
	});
	const isListed = { entries: [dormantWorkspace(savedAtFeature)] };
	const isFromStartup = { entries: [], atStartup: savedAtFeature.snapshot };

	it.each([
		["listed", isListed],
		["known from the last start", isFromStartup],
	])(
		"keeps notes, terminals and review comments where they are when it is added at the main one (%s)",
		async (_name, options) => {
			const app = setup(options);

			await app.add(MAIN_B, { opened: at(MAIN_B) });
			expect(app.note(FEATURE_B)).toBe(`saved ${FEATURE_B}`);
			expect(app.terminals(FEATURE_B)).toEqual(["t1"]);
			expect(app.savedNote(MAIN_B)).toBe(`saved ${MAIN_B}`);

			await app.selectRow(MAIN_B);
			expect(app.note(MAIN_B)).toBe(`saved ${MAIN_B}`);
			expect(app.terminals(MAIN_B)).toEqual(["t2"]);
			expect(backend.created).toEqual([FEATURE_B, MAIN_B]);
			expect(backend.rebaseWorktreeIds).not.toHaveBeenCalled();
		},
	);

	it.each([
		["listed", isListed],
		["known from the last start", isFromStartup],
	])(
		"keeps them also when that folder is deleted (%s)",
		async (_name, options) => {
			const app = setup(options);
			if (options === isListed) await app.run(...notOpened("background"));

			await app.add(MAIN_B, {
				opened: at(MAIN_B),
				worktrees: [worktree(MAIN_B, true)],
			});

			expect(app.note(MAIN_B)).toBe(`saved ${MAIN_B}`);
			expect(app.terminals(MAIN_B)).toEqual(["t1"]);
			expect(app.savedNote(MAIN_B)).toBe(`saved ${MAIN_B}`);
			expect(app.savedNote(FEATURE_B)).toBe(`saved ${FEATURE_B}`);
			expect(backend.created).toEqual([MAIN_B]);
			expect(backend.rebaseWorktreeIds).not.toHaveBeenCalled();
		},
	);

	describe.each([
		[
			"was moved by itself",
			["/repos/B", "/repos/B-f"],
			["/repos/B", "/repos/C-f"],
			{ "/repos/B-f": "/repos/C-f" },
		],
		[
			"was moved with another one inside",
			["/repos/B", "/repos/B-f", "/repos/B-f/.worktrees/g"],
			["/repos/B", "/repos/C-f", "/repos/C-f/.worktrees/g"],
			{
				"/repos/B-f": "/repos/C-f",
				"/repos/B-f/.worktrees/g": "/repos/C-f/.worktrees/g",
			},
		],
		[
			"was renamed with the folder that holds both",
			["/repos/B", "/repos/B-f"],
			["/work/B", "/work/B-f"],
			{ "/repos/B": "/work/B", "/repos/B-f": "/work/B-f" },
		],
		[
			"was renamed with its bare repository",
			["/repos/B/.bare", "/repos/B/main"],
			["/repos/C/.bare", "/repos/C/main"],
			{
				"/repos/B/.bare": "/repos/C/.bare",
				"/repos/B/main": "/repos/C/main",
			},
		],
	])("follows a worktree that %s", (_name, was, is, moved) => {
		const saved = savedWithTerminals(B, was[1], was, was[1]);
		saved.repoId = repoId;
		saved.snapshot.repoId = repoId;

		it.each([
			["listed", { entries: [dormantWorkspace(saved)] }],
			["known from the last start", { entries: [], atStartup: saved.snapshot }],
		])(
			"with its note, terminal and review comments (%s)",
			async (_n, options) => {
				const app = setup(options);

				await app.add(is[1], {
					opened: at(is[1]),
					worktrees: is.map((path, index) => worktree(path, index === 0)),
				});

				expect(app.entry().workspaceState?.selectedWorktreeId).toBe(is[1]);
				expect(app.note(is[1])).toBe(`saved ${was[1]}`);
				expect(app.terminals(is[1])).toEqual(["t1"]);
				expect(is.map((id) => app.savedNote(id))).toEqual(
					was.map((id) => `saved ${id}`),
				);
				expect(app.savedNote(was[1])).toBeUndefined();
				expect(backend.created).toEqual([is[1]]);
				expect(backend.rebaseWorktreeIds.mock.calls).toEqual([[moved]]);

				for (const inside of is.slice(2)) {
					await app.selectRow(inside);
					expect(app.terminals(inside)).toEqual(["t2"]);
				}
			},
		);
	});

	it("is selected as it is when it is loaded there and added at the main one", async () => {
		const app = setup(isListed);
		await app.run("header begins");
		await app.does(() => app.fire("header opens", at(FEATURE_B)));
		await app.run("header lists", "terminals open");
		await app.type(FEATURE_B, "typed");
		await app.goTo(A);

		await app.add(MAIN_B, { opened: at(MAIN_B) });

		expect(app.active()).toBe(B);
		expect(app.note(FEATURE_B)).toBe("typed");
		expect(app.terminals(FEATURE_B)).toEqual(["t1"]);
		expect(app.savedNote(MAIN_B)).toBe(`saved ${MAIN_B}`);
	});

	it.each([
		["saved at the linked one, added at the main one", FEATURE_B, MOVED_B],
		["saved at the main one, added at the linked one", MAIN_B, MOVED_FEATURE_B],
	])(
		"moves along with both worktrees when the repository has moved (%s)",
		async (_name, savedAt, addedAt) => {
			const saved = savedWithTerminals(
				B,
				savedAt,
				[MAIN_B, FEATURE_B],
				FEATURE_B,
			);
			const app = setup({ entries: [dormantWorkspace(saved)] });

			await app.add(addedAt, {
				worktrees: treesAt(MOVED_B, MOVED_FEATURE_B),
			});
			await app.selectRow(MOVED_B);

			expect(app.note(MOVED_B)).toBe(`saved ${MAIN_B}`);
			expect(app.note(MOVED_FEATURE_B)).toBe(`saved ${FEATURE_B}`);
			expect(backend.created).toEqual([MOVED_FEATURE_B, MOVED_B]);
			expect(backend.rebaseWorktreeIds.mock.calls).toEqual([
				[{ [MAIN_B]: MOVED_B, [FEATURE_B]: MOVED_FEATURE_B }],
			]);
		},
	);
});

describe("a workspace is added while a load finds its new id", () => {
	const underNewId = (step: Step): [Step, unknown?] =>
		step.endsWith(" opens") ? [step, openedAt(MAIN_B, C)] : [step];

	it("the add selects what the load has restored", async () => {
		const app = setup();
		for (const step of [...loaded("header"), ...ADD].map(underNewId)) {
			await app.does(() => app.fire(...step));
		}

		expect(app.active()).toBe(C);
		expect(app.listed()).toEqual([A, C]);
		expect(app.note(FEATURE_B, C)).toBe(`saved ${FEATURE_B}`);
		expect(app.terminals(FEATURE_B, C)).toEqual(["t1"]);
	});

	it.each<Actor>(["header", "background"])(
		"no saved note goes in any order (%s)",
		async (by) => {
			const wrong: string[] = [];
			for (const steps of merges(ADD, loaded(by))) {
				const app = setup();
				for (const step of steps.map(underNewId)) {
					await app.does(() => app.fire(...step));
				}
				await app.run("terminals open");
				const kept = app.entry(B)
					? app
							.entry(B)
							.persistedSnapshot!.snapshot.worktreeSessions.map((s) => s.note)
					: [MAIN_B, FEATURE_B].map((id) => app.savedNote(id, C));
				if (
					app.active() !== C ||
					kept.join() !== `saved ${MAIN_B},saved ${FEATURE_B}` ||
					app.errors.length > 0
				) {
					wrong.push(`${steps.join(", ")}: ${app.active()} ${kept.join()}`);
				}
				app.unmount();
			}
			expect(wrong).toEqual([]);
		},
	);
});

describe("a workspace that is not listed is added by its path", () => {
	const moved = { worktrees: treesAt(MOVED_B, MOVED_FEATURE_B) };
	const atStartup = SAVED_B.snapshot;

	it("it comes back with what was saved at the last start", async () => {
		const app = setup({ entries: [], atStartup });

		await app.add(MOVED_B, moved);

		expect(app.active()).toBe(B);
		expect(app.note(MOVED_FEATURE_B)).toBe(`saved ${FEATURE_B}`);
		expect(app.terminals(MOVED_FEATURE_B)).toEqual(["t1"]);
		expect(app.savedNote(MOVED_B)).toBe(`saved ${MAIN_B}`);
		expect(app.setRestoreWarning).toHaveBeenLastCalledWith(
			expect.stringMatching(/^Recovered your previous workspace after/),
		);
		expect(app.setWorkspacePickerOpen.mock.calls).toEqual([[false]]);
	});

	it("it says so when the worktree selected at the last start is gone, and keeps its note", async () => {
		const app = setup({ entries: [], atStartup });

		await app.add(MOVED_B, { worktrees: [worktree(MOVED_B, true)] });

		expect(app.setRestoreWarning).toHaveBeenLastCalledWith(
			expect.stringContaining("selected worktree is no longer available"),
		);
		expect(app.savedNote(MOVED_FEATURE_B)).toBe(`saved ${FEATURE_B}`);
		expect(app.terminals(MOVED_B)).toEqual(["t1"]);
	});

	it("a second add that passes the first while the review comments move changes nothing", async () => {
		const app = setup({ entries: [], atStartup });
		let commentsMoved!: () => void;
		backend.rebaseWorktreeIds.mockImplementationOnce(
			() => new Promise((resolve) => (commentsMoved = () => resolve({}))),
		);
		await app.add(MOVED_B, moved);
		expect(app.listed()).toEqual([A]);
		await app.add(MOVED_B, { ...moved, by: "second add" });
		await app.type(MOVED_FEATURE_B, "typed");

		await app.does(commentsMoved);
		await app.run("terminals open");

		expect(app.note(MOVED_FEATURE_B)).toBe("typed");
		expect(app.terminals(MOVED_FEATURE_B)).toEqual(["t1"]);
		expect(backend.created).toEqual([MOVED_FEATURE_B]);
	});

	it("a note typed into a new workspace stays when its path is added again", async () => {
		const app = setup({ entries: [] });
		await app.add(MAIN_B);
		expect(app.note(MAIN_B)).toBe("");
		await app.type(MAIN_B, "typed");
		await app.goTo(A);

		await app.add(MAIN_B, { by: "second add" });

		expect(app.active()).toBe(B);
		expect(app.note(MAIN_B)).toBe("typed");
	});
});
