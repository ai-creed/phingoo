import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../helpers/app-hooks";
import { fromTerminal } from "../helpers/auto-runs-main";
import { backend } from "../helpers/fake-desktop";
import { savedWithTerminals, worktree } from "../helpers/saved-workspace";

const A = "workspace:A";
const [MAIN, LINKED] = ["/repos/A", "/repos/A/.worktrees/f"];

beforeEach(() => {
	backend.reset();
	backend.folders = { [MAIN]: A };
	backend.worktrees = { [A]: [worktree(MAIN, true), worktree(LINKED, false)] };
});

/** The linked session is on the screen, and both have a terminal. */
async function open() {
	const app = renderApp([]);
	await app.restore(savedWithTerminals(A, MAIN, [MAIN, LINKED], LINKED));
	await app.row(A, MAIN);
	await app.row(A, LINKED);
	const [inMain] = app.panes(A, MAIN);
	const [inLinked] = app.panes(A, LINKED);
	return { app, inMain: inMain!, inLinked: inLinked! };
}

describe("a run outside every workspace whose supervisor exits after the reading", () => {
	it("says that there is no session, and insights stays open", async () => {
		const { app, inMain } = await open();
		const before = app.state(A);
		const board = await app.openBoard({ supervisor: fromTerminal(inMain) });
		backend.running.delete(inMain);

		await board.press();

		expect(board.said()).toBe(
			"Could not go to the session. There is no session to go to any more.",
		);
		expect(board.main.done).toEqual([]);
		expect(app.jumped).toEqual([]);
		expect(app.failures).toEqual([]);
		expect(app.state(A)).toBe(before);
	});

	it("goes to the starter if that still runs", async () => {
		const { app, inMain, inLinked } = await open();
		const board = await app.openBoard({
			supervisor: fromTerminal(inLinked),
			startedBy: fromTerminal(inMain),
		});
		backend.running.delete(inLinked);

		await board.press();

		expect(board.said()).toBeUndefined();
		expect(app.state(A)?.selectedWorktreeId).toBe(MAIN);
		expect(app.jumped).toEqual([`focus ${inMain}`, "close the board"]);
	});
});

it("a run of a workspace whose terminals have exited goes to its main session", async () => {
	const { app, inLinked } = await open();
	const board = await app.openBoard({
		supervisor: fromTerminal(inLinked),
		repoRoot: MAIN,
	});
	backend.running.delete(inLinked);

	await board.press();

	expect(board.said()).toBeUndefined();
	expect(app.state(A)?.selectedWorktreeId).toBe(MAIN);
	expect(app.jumped).toEqual(["close the board"]);
});

it("a main process that fails while it looks says why", async () => {
	const { app, inMain } = await open();
	const board = await app.openBoard({ supervisor: fromTerminal(inMain) });
	vi.spyOn(backend.running, "values").mockImplementation(() => {
		throw new Error("no terminals");
	});

	await board.press();

	expect(board.said()).toBe("Could not go to the session. no terminals");
	expect(board.main.done).toEqual([]);
	expect(app.jumped).toEqual([]);
});
