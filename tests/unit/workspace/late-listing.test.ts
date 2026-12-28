import { beforeEach, describe, expect, it } from "vitest";
import { renderApp } from "../helpers/app-hooks";
import { backend } from "../helpers/fake-desktop";
import {
	dormantWorkspace,
	savedWithTerminals,
	worktree,
} from "../helpers/saved-workspace";

const B = "workspace:B";
const MAIN = "/repos/B";
const LINKED = "/work/linked";
const NEW = `${MAIN}/.worktrees/new`;

const list = (...ids: string[]) =>
	ids.map((id, index) => worktree(id, index === 0));

beforeEach(() => backend.reset());

/** B is on the screen, with a saved session for LINKED that is not opened. */
async function start(...listed: string[]) {
	backend.folders = { [MAIN]: B };
	backend.worktrees = { [B]: list(MAIN, ...listed) };
	const app = renderApp([
		dormantWorkspace(savedWithTerminals(B, MAIN, [MAIN, LINKED], MAIN)),
	]);
	await app.header(B);
	backend.holds = ["list worktrees"];
	return app;
}
type App = Awaited<ReturnType<typeof start>>;

const sessions = (app: App) => Object.keys(app.state(B)!.sessionsByWorktreeId);

describe("a listing that arrives after a newer one", () => {
	const newerFirst = async (app: App) => {
		await app.release(1);
		while (backend.held.length > 0) await app.release();
	};

	it("does not end the session of a worktree that was created since", async () => {
		const app = await start();
		await app.refresh();
		await app.createWorktree("new", "typed");
		await newerFirst(app);

		expect(app.session(B, NEW)?.title).toBe("typed");
	});

	it("does not end a saved session whose worktree is back", async () => {
		const app = await start();
		await app.refresh();
		backend.worktrees[B] = list(MAIN, LINKED);
		await app.refresh();
		await newerFirst(app);

		expect(app.saved(B, LINKED)?.note).toBe(`saved ${LINKED}`);
		await app.row(B, LINKED);
		expect(app.session(B, LINKED)?.note).toBe(`saved ${LINKED}`);
		expect(app.panes(B, LINKED)).toHaveLength(1);
	});

	it("does not bring back the session of a worktree that was removed since", async () => {
		const app = await start(LINKED);
		await app.refresh();
		await app.removeWorktree(LINKED);
		await newerFirst(app);

		expect(sessions(app)).toEqual([MAIN]);
	});
});

it("a listing counts while a newer one is still to come, or has failed", async () => {
	const app = await start();
	backend.worktrees[B] = list(MAIN, NEW);
	await app.refresh();
	await app.refresh();
	await app.refresh();
	backend.fails = ["list worktrees"];
	await app.release(2);
	backend.fails = [];

	await app.release(0);

	expect(sessions(app)).toEqual([MAIN, NEW]);
	expect(backend.held).toHaveLength(1);
});
