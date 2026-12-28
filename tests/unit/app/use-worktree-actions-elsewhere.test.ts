import { beforeEach, describe, expect, it } from "vitest";
import { renderApp } from "../helpers/app-hooks";
import { backend } from "../helpers/fake-desktop";
import { loadedWorkspace, worktree } from "../helpers/saved-workspace";

const A = "workspace:A";
const B = "workspace:B";
const MAIN_A = "/repos/A";
const MAIN_B = "/repos/B";
const LINKED = "/repos/B/.worktrees/linked";

beforeEach(() => backend.reset());

/** A has one terminal; B is on the screen, with two in its linked worktree. */
async function start() {
	backend.worktrees = {
		[A]: [worktree(MAIN_A, true)],
		[B]: [worktree(MAIN_B, true), worktree(LINKED, false)],
	};
	const app = renderApp([
		loadedWorkspace(A, backend.worktrees[A]),
		loadedWorkspace(B, backend.worktrees[B]),
	]);
	await app.addShell();
	await app.header(B);
	await app.select(B, LINKED);
	await app.addShell();
	await app.addShell();
	return app;
}
type App = Awaited<ReturnType<typeof start>>;

/** The operator goes to A at the first `held` calls, and then all go on. */
async function leaveAt(app: App, held: string) {
	expect([...new Set(backend.held.map(({ call }) => call))]).toEqual([held]);
	await app.header(A);
	backend.holds = [];
	while (backend.held.length > 0) await app.release();
	expect(app.active()).toBe(A);
}

describe("a worktree action goes on in its workspace when the operator goes to another", () => {
	it.each(["stop terminal", "remove worktree", "list worktrees"] as const)(
		"a removal ends every terminal of the worktree (left at: %s)",
		async (call) => {
			const app = await start();
			expect(app.panes(B, LINKED)).toEqual(["t2", "t3"]);
			backend.holds = [call];

			await app.removeWorktree(LINKED);
			await leaveAt(app, call);

			expect([...backend.running.keys()]).toEqual(["t1"]);
			expect(app.panes(A, MAIN_A)).toEqual(["t1"]);
			expect(app.session(B, LINKED)).toBeUndefined();
			expect(app.processes(B)).toEqual([]);
		},
	);

	it.each(["create worktree", "list worktrees"] as const)(
		"a creation keeps the title that was typed (left at: %s)",
		async (call) => {
			const app = await start();
			backend.holds = [call];

			await app.createWorktree("new", "typed");
			await leaveAt(app, call);

			expect(app.session(B, "/repos/B/.worktrees/new")?.title).toBe("typed");
		},
	);
});
