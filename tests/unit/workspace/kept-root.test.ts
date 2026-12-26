import { beforeEach, describe, expect, it } from "vitest";
import { renderApp } from "../helpers/app-hooks";
import { backend } from "../helpers/fake-desktop";
import {
	dormantWorkspace,
	loadedWorkspace,
	savedWithTerminals,
	worktree,
} from "../helpers/saved-workspace";

const A = "workspace:A";
const B = "workspace:B";
const MAIN_A = "/repos/A";
const MAIN_B = "/repos/B";
const LINK_TO_B = "/links/B";
const ONE = "/work/one";
const TWO = "/work/two";

beforeEach(() => backend.reset());

/** A is on the screen, B is listed as it was saved at `root`. */
function start(root: string) {
	const folders = [MAIN_B, ONE, TWO, root];
	backend.folders = {
		[MAIN_A]: A,
		...Object.fromEntries(folders.map((folder) => [folder, B])),
	};
	backend.worktrees = {
		[A]: [worktree(MAIN_A, true)],
		[B]: [worktree(MAIN_B, true), worktree(ONE, false), worktree(TWO, false)],
	};
	return renderApp([
		loadedWorkspace(A, backend.worktrees[A]),
		dormantWorkspace(savedWithTerminals(B, root, [MAIN_B, ONE, TWO], MAIN_B)),
	]);
}
type App = ReturnType<typeof start>;

/** The folder of a worktree is deleted outside the app. */
const deleteFolder = (folder: string) => {
	delete backend.folders[folder];
	backend.worktrees[B] = backend.worktrees[B].filter(({ id }) => id !== folder);
};

describe.each<[string, (app: App) => Promise<void>]>([
	["is not loaded", async () => {}],
	["is loaded", (app) => app.hydrate(B)],
	["is on the screen", (app) => app.header(B)],
])("a workspace that %s", (_state, arrive) => {
	it.each([
		["its main folder", MAIN_B, "a linked one", TWO, MAIN_B],
		["a linked folder", ONE, "another", TWO, ONE],
		["a linked folder", ONE, "the main one", MAIN_B, MAIN_B],
		["a linked folder", ONE, "the same", ONE, ONE],
		["a link to its main folder", LINK_TO_B, "a linked one", TWO, LINK_TO_B],
	])(
		"was opened at %s (%s) and is added at %s (%s) has its root at %s",
		async (_was, was, _what, added, root) => {
			const app = start(was);
			await arrive(app);

			await app.add(added);

			expect(app.active()).toBe(B);
			expect(app.entry(B).repository.rootPath).toBe(root);
			expect(backend.roots[B]).toBe(root);
			for (const id of [MAIN_B, ONE, TWO]) {
				expect(app.saved(B, id)?.note).toBe(`saved ${id}`);
			}
			expect(backend.rebased).toEqual([]);
		},
	);

	it("goes on listing its worktrees once the linked one that was added is removed", async () => {
		const app = start(MAIN_B);
		await arrive(app);
		await app.add(TWO);

		await app.removeWorktree(TWO);

		expect(Object.keys(app.state(B)!.sessionsByWorktreeId)).toEqual([
			MAIN_B,
			ONE,
		]);
		expect(backend.folders[app.entry(B).repository.rootPath]).toBe(B);
	});

	it("has the added folder as its root once its own is gone", async () => {
		const app = start(ONE);
		await arrive(app);
		deleteFolder(ONE);

		await app.add(TWO);

		expect(app.entry(B).repository.rootPath).toBe(TWO);
		expect(backend.roots[B]).toBe(TWO);
		expect(app.saved(B, MAIN_B)?.note).toBe(`saved ${MAIN_B}`);
	});
});
