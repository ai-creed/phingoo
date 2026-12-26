import { beforeEach, describe, expect, it } from "vitest";
import { renderApp } from "../helpers/app-hooks";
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
const MAIN_A = "/repos/A";

/** The main worktree, a linked one, and one that git does not list. */
type Paths = [main: string, linked: string, missing: string];
type Move = { was: Paths; is: Paths; openedAt: string; addedAt: string };

const moves: [string, Move][] = [
	[
		"the linked folder that it was opened at",
		{
			was: ["/repos/B", "/work/linked", "/work/gone"],
			is: ["/repos/B", "/work/moved", "/work/gone"],
			openedAt: "/work/linked",
			addedAt: "/work/moved",
		},
	],
	[
		"its repository",
		{
			was: ["/repos/B", "/repos/B/.worktrees/f", "/repos/B/.worktrees/gone"],
			is: ["/new/B", "/new/B/.worktrees/f", "/new/B/.worktrees/gone"],
			openedAt: "/repos/B",
			addedAt: "/new/B",
		},
	],
	[
		"its repository and the linked folder that it was opened at",
		{
			was: ["/all/B", "/all/linked", "/all/B/gone"],
			is: ["/new/B", "/new/linked", "/new/B/gone"],
			openedAt: "/all/linked",
			addedAt: "/new/linked",
		},
	],
	[
		"nothing, and it is added at its main folder",
		{
			was: ["/repos/B", "/work/linked", "/work/gone"],
			is: ["/repos/B", "/work/linked", "/work/gone"],
			openedAt: "/work/linked",
			addedAt: "/repos/B",
		},
	],
];

const listed = ([main, linked]: Paths) => [
	worktree(main, true),
	worktree(linked, false),
];

beforeEach(() => {
	backend.reset();
	editor.reset();
});

/** A is on the screen, B is loaded in the background. */
async function start({ was, openedAt, addedAt }: Move) {
	backend.folders = { [MAIN_A]: A, [openedAt]: B, [addedAt]: B };
	backend.worktrees = { [A]: [worktree(MAIN_A, true)], [B]: listed(was) };
	const app = renderApp(
		[
			loadedWorkspace(A, backend.worktrees[A]),
			dormantWorkspace(savedWithTerminals(B, openedAt, was, was[1])),
		],
		{ useAlso: useFakeEditor },
	);
	await app.hydrate(B);
	return app;
}
type App = Awaited<ReturnType<typeof start>>;

const openBoth = async (app: App, [main, linked]: Paths) => {
	await app.row(B, main);
	await app.row(B, linked);
	await app.addShell();
};

describe.each(moves)("when %s has moved", (_what, move) => {
	const { was, is, addedAt } = move;
	const movedIds = Object.fromEntries(
		was.map((id, index) => [id, is[index]]).filter(([from, to]) => from !== to),
	);

	it.each<[string, (app: App) => Promise<void>]>([
		["not opened yet", async () => {}],
		[
			"open and left for another one",
			async (app) => {
				await openBoth(app, was);
				await app.header(A);
			},
		],
		["open and on the screen", (app) => openBoth(app, was)],
	])("a workspace that is %s goes with it", async (_state, arrive) => {
		const app = await start(move);
		await arrive(app);
		await app.type(B, was[1], "typed");
		await app.rename(B, was[1], "renamed");
		const number = app.state(B)!.nextAdHocNumberByWorktreeId[was[1]];
		const before = was.map((id) => app.panes(B, id));
		const running = [...backend.running.keys()];
		backend.worktrees[B] = listed(is);

		await app.add(addedAt);

		const isOpen = running.length > 0;
		const check = () => {
			const state = app.state(B)!;
			expect(app.active()).toBe(B);
			expect(app.entry(B).repository.rootPath).toBe(addedAt);
			expect(app.entry(B).worktrees).toEqual(listed(is));
			expect(Object.keys(state.sessionsByWorktreeId)).toEqual(is.slice(0, 2));
			expect(state.selectedWorktreeId).toBe(is[1]);
			expect(state.nextAdHocNumberByWorktreeId[is[1]]).toBe(number);
			expect(app.session(B, is[1])).toMatchObject({
				worktreeId: is[1],
				note: "typed",
				title: "renamed",
			});
			expect(is.map((id) => app.saved(B, id)?.note)).toEqual([
				`saved ${was[0]}`,
				"typed",
				`saved ${was[2]}`,
			]);
			for (const id of Object.keys(movedIds)) {
				expect(app.saved(B, id)).toBeUndefined();
			}
			if (isOpen) expect(is.map((id) => app.panes(B, id))).toEqual(before);
			expect(app.hidden()).toEqual([]);
			expect(backend.rebased).toEqual(
				Object.keys(movedIds).length > 0 ? [movedIds] : [],
			);
		};
		check();
		await app.refresh();
		check();

		await app.row(B, is[0]);
		await app.row(B, is[1]);
		if (isOpen) expect([...backend.running.keys()]).toEqual(running);
		else expect(backend.created).toEqual([is[1], is[0]]);
	});

	it("what is typed while its path is being added goes with it", async () => {
		const app = await start(move);
		await openBoth(app, was);
		backend.worktrees[B] = listed(is);
		backend.holds = ["list worktrees"];
		await app.add(addedAt);

		await app.type(B, was[1], "typed late");
		await app.release();

		expect(app.session(B, is[1])?.note).toBe("typed late");
	});

	it("a pane that is restarted afterwards starts in the folder of now", async () => {
		const app = await start(move);
		await openBoth(app, was);
		backend.worktrees[B] = listed(is);
		await app.add(addedAt);

		await app.restart(`p:${was[1]}`);

		expect(backend.created.at(-1)).toBe(is[1]);
		expect(app.panes(B, is[1])[0]).toBe(`t${backend.created.length}`);
		expect(app.hidden()).toEqual([]);
	});
});

it.each([moves[1], moves[3]])(
	"when %s has moved, a worktree that is gone by then ends at the next refresh",
	async (_what, move) => {
		const { was, is, addedAt } = move;
		const app = await start(move);
		await openBoth(app, was);
		backend.worktrees[B] = [worktree(is[0], true)];

		await app.add(addedAt);
		await app.refresh();

		expect(Object.keys(app.state(B)!.sessionsByWorktreeId)).toEqual([is[0]]);
		expect([...backend.running.keys()]).toEqual(app.panes(B, is[0]));
		expect(app.hidden()).toEqual([]);
	},
);

describe("an edit in the workspace whose folder has moved", () => {
	const [, move] = moves[1];
	const { was, is, addedAt } = move;
	const startWithFile = async () => {
		const app = await start(move);
		editor.workspaceId = B;
		await openBoth(app, was);
		backend.worktrees[B] = listed(is);
		return app;
	};

	it("is asked about before the workspace goes with the folder", async () => {
		const app = await startWithFile();
		editor.hasEdits = true;

		await app.add(addedAt);
		expect([editor.asked, editor.lost]).toEqual([1, 0]);
		expect(app.entry(B).repository.rootPath).toBe(was[0]);

		await app.does(() => editor.answer("proceed"));
		expect([editor.asked, editor.lost]).toEqual([1, 0]);
		expect(app.state(B)?.selectedWorktreeId).toBe(is[1]);
	});

	it("stays, with everything else, when that is canceled", async () => {
		const app = await startWithFile();
		editor.hasEdits = true;
		const before = app.entry(B);

		await app.add(addedAt);
		await app.does(() => editor.answer("cancel"));

		expect([editor.hasEdits, editor.lost]).toEqual([true, 0]);
		expect(app.entry(B)).toEqual(before);
		expect(backend.rebased).toEqual([]);
	});

	it("is not asked about when nothing on the screen moves", async () => {
		const [, opensAtMain] = moves[3];
		const app = await start(opensAtMain);
		editor.workspaceId = B;
		await openBoth(app, opensAtMain.was);
		editor.hasEdits = true;

		await app.add(opensAtMain.addedAt);

		expect([editor.asked, editor.lost]).toEqual([0, 0]);
		expect(app.entry(B).repository.rootPath).toBe(opensAtMain.addedAt);
	});
});
