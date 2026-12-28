import { beforeEach, describe, expect, it } from "vitest";
import { renderApp } from "../helpers/app-hooks";
import { everyOrder } from "../helpers/every-order";
import { backend } from "../helpers/fake-desktop";
import { editor, useFakeEditor } from "../helpers/fake-editor";
import {
	dormantWorkspace,
	loadedWorkspace,
	savedWithTerminals,
	worktree,
} from "../helpers/saved-workspace";

const A = "workspace:A";
const B = "workspace:B";
const C = "workspace:C";
const MAIN_A = "/repos/A";
const MAIN_B = "/repos/B";
const MAIN_C = "/repos/C";
const LINKED = "/repos/B/.worktrees/linked";
const LINKED_A = "/repos/A/.worktrees/linked";
const NEW_A = "/repos/A/.worktrees/new";
const NEW_B = "workspace:B under its new id";

beforeEach(() => {
	backend.reset();
	editor.reset();
});

/** A is on the screen with a file in an editor; B and C are not loaded. */
function start(seeing: (workspaceId: string | null) => void = () => {}) {
	backend.folders = { [MAIN_A]: A, [MAIN_B]: B, [MAIN_C]: C };
	backend.worktrees = {
		[A]: [worktree(MAIN_A, true)],
		[B]: [worktree(MAIN_B, true), worktree(LINKED, false)],
		[C]: [worktree(MAIN_C, true)],
	};
	editor.workspaceId = A;
	return renderApp(
		[
			loadedWorkspace(A, backend.worktrees[A]),
			dormantWorkspace(savedWithTerminals(B, MAIN_B, [MAIN_B, LINKED], LINKED)),
			dormantWorkspace(savedWithTerminals(C, MAIN_C, [MAIN_C], MAIN_C)),
		],
		{
			useAlso: (workspaces) => {
				seeing(workspaces.activeWorkspaceId);
				useFakeEditor(workspaces);
			},
		},
	);
}
type App = ReturnType<typeof start>;

/** The ways to B, and the session that each asks for. */
const ways: [string, string, (app: App) => Promise<void>][] = [
	["a click on the header, or a shortcut", LINKED, (app) => app.header(B)],
	["a click on a row", MAIN_B, (app) => app.row(B, MAIN_B)],
	["a jump", MAIN_B, (app) => app.jump(B)],
	["an add of its path", LINKED, (app) => app.add(MAIN_B)],
];

const releaseAll = async (app: App) => {
	while (backend.held.length > 0) await app.release();
};
const onScreen = (app: App) => app.state(app.active()!)?.selectedWorktreeId;

describe.each(ways)("%s", (_way, asked, go) => {
	it.each([
		["while the workspace loads", false],
		["before the click and again while it loads", true],
	])("asks once about edits made %s", async (_when, isEditedBefore) => {
		const app = start();
		backend.holds = ["open"];
		editor.hasEdits = isEditedBefore;
		await go(app);
		expect(editor.asked).toBe(0);
		editor.hasEdits = true;

		await releaseAll(app);
		expect([app.active(), editor.asked, editor.lost]).toEqual([A, 1, 0]);
		await app.does(() => editor.answer("proceed"));

		expect(onScreen(app)).toBe(asked);
		expect([editor.asked, editor.lost]).toEqual([1, 0]);
		expect(backend.created).toEqual([asked]);
	});

	it("keeps the screen and the edits when it is canceled", async () => {
		const app = start();
		backend.holds = ["open"];
		await go(app);
		editor.hasEdits = true;
		await releaseAll(app);

		await app.does(() => editor.answer("cancel"));

		expect([app.active(), editor.hasEdits, editor.lost]).toEqual([A, true, 0]);
		// Loaded, with nothing started and every session as it was saved.
		expect(app.entry(B).hydrationState).toBe("inactiveLive");
		expect(backend.created).toEqual([]);
		for (const id of [MAIN_B, LINKED]) {
			expect(app.saved(B, id)?.note).toBe(`saved ${id}`);
		}

		editor.hasEdits = false;
		backend.holds = [];
		await go(app);
		expect(onScreen(app)).toBe(asked);
		expect(backend.created).toEqual([asked]);
	});

	it.each([
		["is not loaded", false],
		["is loaded", true],
	])(
		"asks nothing without edits, and opens only its session, when the workspace %s",
		async (_state, isLoaded) => {
			const app = start();
			if (isLoaded) await app.hydrate(B);

			await go(app);

			expect(editor.asked).toBe(0);
			expect(onScreen(app)).toBe(asked);
			expect(backend.created).toEqual([asked]);
		},
	);
});

it.each(ways)(
	"%s loads and shows the workspace that is left once another is removed",
	async (_way, asked, go) => {
		const app = start();
		await app.remove(A);
		expect([app.active(), app.state(B)]).toEqual([B, null]);
		backend.holds = ["open"];

		await go(app);
		await releaseAll(app);

		expect(onScreen(app)).toBe(asked);
		expect(app.entry(B).hydrationState).toBe("active");
		expect(backend.created).toEqual([asked]);
	},
);

it.each(ways)(
	"%s, then a click elsewhere while the workspace loads",
	async (way, asked, go) => {
		const app = start();
		backend.holds = ["open"];
		await go(app);
		backend.holds = [];
		await app.header(C);

		await releaseAll(app);

		// What was added is shown in the end, any other request is over.
		const isAdded = way === "an add of its path";
		expect(app.active()).toBe(isAdded ? B : C);
		expect(backend.created).toEqual(isAdded ? [MAIN_C, asked] : [MAIN_C]);
	},
);

describe.each(ways)("%s", (way, asked, go) => {
	/** A has a second worktree, which is on the screen. */
	const startOnLinked = async () => {
		const app = start();
		editor.workspaceId = "";
		backend.worktrees[A] = [worktree(MAIN_A, true), worktree(LINKED_A, false)];
		await app.refresh();
		await app.row(A, LINKED_A);
		return app;
	};

	it.each<[string, (app: App) => Promise<void>, string]>([
		["a creation in A", (app) => app.createWorktree("new"), NEW_A],
		["a removal in A", (app) => app.removeWorktree(LINKED_A), MAIN_A],
		[
			"a refresh that no longer finds the session on the screen",
			(app) => {
				backend.worktrees[A] = [worktree(MAIN_A, true)];
				return app.refresh();
			},
			MAIN_A,
		],
	])(
		"goes on when %s ends while the workspace loads",
		async (_what, happen, left) => {
			const app = await startOnLinked();
			backend.holds = ["open"];
			await go(app);
			await happen(app);
			expect(onScreen(app)).toBe(left);

			await releaseAll(app);

			expect(onScreen(app)).toBe(asked);
			expect(backend.created).toEqual([asked]);
		},
	);

	it.each<[string, (app: App) => Promise<void>]>([
		["a row of the workspace on the screen", (app) => app.row(A, MAIN_A)],
		["a shortcut to another of its sessions", (app) => app.shortcut(MAIN_A)],
		["a voice focus on another of its sessions", (app) => app.voice(MAIN_A)],
	])("ends when the operator asks for %s meanwhile", async (_what, choose) => {
		const app = await startOnLinked();
		backend.holds = ["open"];
		await go(app);
		await choose(app);

		await releaseAll(app);

		// What was added is shown in the end.
		const isAdded = way === "an add of its path";
		expect(onScreen(app)).toBe(isAdded ? asked : MAIN_A);
		expect(app.state(A)?.selectedWorktreeId).toBe(MAIN_A);
	});
});

// Without the last way: an add looks for a listed workspace by the id of now.
describe.each(ways.slice(0, 3))("%s", (_way, asked, go) => {
	it.each([
		["not loaded", false],
		["loaded", true],
	])(
		"shows no third workspace, one that is %s, when the selected one gets a new id",
		async (_state, isLoaded) => {
			const seen = new Set<string | null>();
			const app = start((id) => seen.add(id));
			if (isLoaded) await app.hydrate(C);
			await app.remove(A);
			backend.folders[MAIN_B] = NEW_B;
			backend.worktrees[NEW_B] = backend.worktrees[B];
			seen.clear();

			await go(app);

			expect(app.active()).toBe(NEW_B);
			expect(onScreen(app)).toBe(asked);
			expect(app.entry(NEW_B).hydrationState).toBe("active");
			expect(app.entry(B)).toBeUndefined();
			expect([...seen].filter((id) => id !== B && id !== NEW_B)).toEqual([]);
			expect(backend.created).toEqual([asked]);
		},
	);
});

it.each<[string, (app: App) => Promise<void>]>([
	["a click on its header", (app) => app.header(B)],
	["a click on a row", (app) => app.row(B, MAIN_B)],
	["a jump", (app) => app.jump(B)],
	["the background", (app) => app.hydrate(B)],
])(
	"a workspace that is removed while it loads for %s stays away",
	async (_way, load) => {
		const app = start();
		backend.holds = ["open"];
		await load(app);
		await app.remove(B);

		await releaseAll(app);

		expect(app.entry(B)).toBeUndefined();
		expect(app.active()).toBe(A);
		expect(backend.created).toEqual([]);
	},
);

describe.each([
	["the background is first", ["hydrate", "header"]],
	["the operator is first", ["header", "hydrate"]],
] as const)(
	"one load serves the background and the operator: %s",
	(_n, order) => {
		it.each([
			["succeeds", false],
			["fails", true],
		])("it %s", async (_result, fails) => {
			const app = start();
			backend.holds = ["open"];
			for (const ask of order) await app[ask](B);
			if (fails) backend.fails = ["open"];
			expect(backend.held).toHaveLength(1);

			await releaseAll(app);

			expect(app.active()).toBe(fails ? A : B);
			expect(app.entry(B).hydrationState).toBe(fails ? "dormant" : "active");
			expect(backend.created).toEqual(fails ? [] : [LINKED]);
		});
	},
);

/** What each may leave on the screen. */
const requests: Record<string, [string[], (app: App) => Promise<void>]> = {
	"row of B": [[MAIN_B], (app) => app.row(B, MAIN_B)],
	"header of B": [[LINKED, MAIN_B], (app) => app.header(B)],
	"path of B": [[LINKED, MAIN_B], (app) => app.add(MAIN_B)],
	"jump to C": [[MAIN_C], (app) => app.jump(C)],
	"header of A": [[MAIN_A], (app) => app.header(A)],
};
const names = Object.keys(requests);

describe.each([
	["no edits", false, "proceed"],
	["edits at any time, given up", true, "proceed"],
	["edits at any time, kept", true, "cancel"],
] as const)("two requests in every order, %s", (_edits, edits, answer) => {
	it.each(names.flatMap((one) => names.map((two) => [one, two])))(
		"%s, %s",
		async (...pair) => {
			const wrong: string[] = [];
			await everyOrder(async (choose) => {
				backend.reset();
				editor.reset();
				const app = start();
				backend.holds = ["open"];
				const todo = [...pair];
				let isEdited = !edits;
				const order: string[] = [];
				const shown = new Set([MAIN_A]);
				let hasJumpedLast = false;
				for (;;) {
					const events: [string, () => Promise<void> | void][] = [];
					if (todo.length > 0) {
						const [, go] = requests[todo[0]];
						events.push([
							todo[0],
							() => {
								todo.shift();
								return go(app);
							},
						]);
					}
					for (const index of backend.held.keys()) {
						events.push([`(open ${index})`, () => app.release(index)]);
					}
					if (!isEdited && app.active() === A) {
						events.push([
							"edit",
							() => {
								isEdited = editor.hasEdits = true;
							},
						]);
					}
					if (editor.reply) {
						events.push([answer, () => app.does(() => editor.answer(answer))]);
					}
					if (events.length === 0) break;
					const [name, run] = events[choose(events.length)];
					order.push(name);
					const mayArrive = todo.length === 0 && onScreen(app) !== MAIN_C;
					await run();
					shown.add(onScreen(app)!);
					hasJumpedLast ||= mayArrive && onScreen(app) === MAIN_C;
				}

				const found: string[] = [];
				if (editor.lost > 0) found.push("edits are lost");
				if (backend.created.some((folder) => !shown.has(folder))) {
					found.push("a session was opened that nobody has seen");
				}
				if (new Set(backend.created).size < backend.created.length) {
					found.push("a session was opened twice");
				}
				// The latest one, or a path whose load has ended after that, but not
				// what was asked for before a jump has arrived.
				const wanted = hasJumpedLast
					? ["jump to C"]
					: [pair[1], ...pair.filter((name) => name === "path of B")];
				if (
					!edits &&
					!wanted.some((name) => requests[name][0].includes(onScreen(app)!))
				) {
					found.push(`${onScreen(app)} is on the screen`);
				}
				if (found.length > 0) wrong.push(`${order.join(", ")}: ${found}`);
				app.unmount();
			});
			expect(wrong).toEqual([]);
		},
	);
});
