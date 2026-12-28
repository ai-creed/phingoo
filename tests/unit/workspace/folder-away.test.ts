import { renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PersistedSavedWorkspace } from "../../../shared/models/persisted-workspace-state";
import { buildSavedWorkspace } from "../../../src/features/workspace/logic/workspace-persistence";
import { renderApp } from "../helpers/app-hooks";
import { backend } from "../helpers/fake-desktop";
import { git, makeRepository, useRealGit } from "../helpers/real-git";
import {
	dormantWorkspace,
	loadedWorkspace,
	savedWithTerminals,
	worktree,
} from "../helpers/saved-workspace";

const A = "workspace:A";
const MAIN_A = "/repos/A";

let real: ReturnType<typeof useRealGit>;
let main: string;
let linked: string;
let elsewhere: string;
let B: string;

beforeEach(async () => {
	backend.reset();
	real = useRealGit();
	main = join(real.dir, "B");
	linked = join(real.dir, "f");
	elsewhere = join(real.dir, "elsewhere");
	makeRepository(main, linked);
	B = await real.workspaceAt(main);
});
afterEach(() => real.clean());

const show = async (saved: PersistedSavedWorkspace) => {
	const app = renderApp([
		loadedWorkspace(A, [worktree(MAIN_A, true)]),
		dormantWorkspace(saved),
	]);
	await app.header(B);
	return app;
};
type App = Awaited<ReturnType<typeof show>>;

/** B is on the screen, and the session of `linked` is not opened. */
const start = () => {
	const saved = savedWithTerminals(B, main, [main, linked], main);
	const [, session] = saved.snapshot.worktreeSessions;
	session.title = "saved title";
	// Goes on since before the window was reloaded.
	session.processSessions[0].terminalSessionId = "t-before";
	backend.running.set("t-before", {
		id: "t-before",
		workspaceId: B,
		worktreeId: linked,
	});
	return show(saved);
};
const savedNow = (app: App) => {
	const { rootPath, repoId } = app.entry(B).repository;
	return buildSavedWorkspace(B, rootPath, repoId, app.state(B)!);
};
const isListed = (app: App, id: string) =>
	app.entry(B).worktrees.some((each) => each.id === id);

const goAway = async (app: App) => {
	renameSync(linked, elsewhere);
	await app.refresh();
	expect(isListed(app, linked)).toBe(false);
};
const comeBack = async (app: App) => {
	renameSync(elsewhere, linked);
	await app.refresh();
	expect(isListed(app, linked)).toBe(true);
};
/** Its row is clicked: note, title, tab and terminal are the ones of before. */
const expectOpensAsItWas = async (
	app: App,
	{ note = `saved ${linked}`, title = "saved title" } = {},
) => {
	expect(app.session(B, linked)).toMatchObject({ note, title });
	await app.row(B, linked);
	expect(app.session(B, linked)).toMatchObject({ note, title });
	expect(app.panes(B, linked)).toEqual(["t-before"]);
	expect([...backend.running.keys()]).toContain("t-before");
};

describe("a session that is not opened, whose folder is away while its workspace is refreshed", () => {
	it.each([1, 3])(
		"is there again when the folder is back, after %i refreshes",
		async (refreshes) => {
			const app = await start();
			await goAway(app);
			for (let more = 1; more < refreshes; more++) await app.refresh();
			await comeBack(app);

			await expectOpensAsItWas(app);
		},
	);

	it("keeps the title and the note that it was given since the load", async () => {
		const app = await start();
		await app.dispatch(B, {
			type: "session/setNote",
			worktreeId: linked,
			note: "typed by now",
		});
		await app.dispatch(B, {
			type: "session/setTitle",
			worktreeId: linked,
			title: "renamed",
		});
		await goAway(app);
		await comeBack(app);

		await expectOpensAsItWas(app, { note: "typed by now", title: "renamed" });
	});

	it("is saved meanwhile, and there again after a restart of the app", async () => {
		const first = await start();
		await goAway(first);
		const saved = savedNow(first);
		first.unmount();

		const app = await show(saved);
		await comeBack(app);

		await expectOpensAsItWas(app);
	});

	it("can be away again and again", async () => {
		const app = await start();
		for (let times = 0; times < 2; times++) {
			await goAway(app);
			await comeBack(app);
		}

		await expectOpensAsItWas(app);
	});

	it("waits as after a load when its repository moves meanwhile", async () => {
		const app = await start();
		await goAway(app);
		const newMain = join(real.dir, "new B");
		renameSync(main, newMain);
		await app.add(newMain);
		await app.refresh();
		renameSync(elsewhere, linked);
		git(newMain, "worktree", "repair", linked);
		await app.refresh();

		await expectOpensAsItWas(app);
	});

	it("is not touched by a refresh that cannot ask git for its name", async () => {
		const app = await start();
		renameSync(linked, elsewhere);
		backend.fails = ["list worktree ids"];
		const before = app.entry(B);
		await app.refresh().catch(() => {});
		expect(app.entry(B)).toEqual(before);
		backend.fails = [];

		await app.refresh();
		await comeBack(app);

		await expectOpensAsItWas(app);
	});

	it("comes back while git is asked for its name", async () => {
		const app = await start();
		renameSync(linked, elsewhere);
		backend.holds = ["list worktree ids"];
		await app.refresh();
		renameSync(elsewhere, linked);
		await app.release();
		backend.holds = [];
		await app.refresh();

		await expectOpensAsItWas(app);
	});
});

describe("a session that is not opened ends when git no longer names its worktree", () => {
	const again = () => git(main, "worktree", "add", "-q", "-B", "f", linked);
	const goes: [string, (app: App) => Promise<void>][] = [
		["removed in the app", (app) => app.removeWorktree(linked)],
		[
			"removed with git",
			async (app) => {
				git(main, "worktree", "remove", linked);
				await app.refresh();
			},
		],
		[
			"deleted and pruned",
			async (app) => {
				rmSync(linked, { recursive: true });
				git(main, "worktree", "prune");
				await app.refresh();
			},
		],
		[
			"deleted, and pruned later",
			async (app) => {
				rmSync(linked, { recursive: true });
				await app.refresh();
				git(main, "worktree", "prune");
				await app.refresh();
			},
		],
		[
			"away, and removed later",
			async (app) => {
				await goAway(app);
				git(main, "worktree", "remove", "--force", linked);
				await app.refresh();
			},
		],
	];

	it.each(goes)(
		"%s: one that is made at its path later starts empty",
		async (_, go) => {
			const app = await start();
			await go(app);

			expect(app.saved(B, linked)).toBeUndefined();
			expect([...backend.running.keys()]).not.toContain("t-before");

			again();
			await app.refresh();
			await app.row(B, linked);

			expect(app.session(B, linked)).toMatchObject({ note: "", title: "" });
			expect(app.panes(B, linked)).not.toContain("t-before");
		},
	);

	it("not so one that was missing at the load already", async () => {
		renameSync(linked, elsewhere);
		const app = await start();
		git(main, "worktree", "prune");
		await app.refresh();
		await app.refresh();

		expect(app.saved(B, linked)).toMatchObject({ note: `saved ${linked}` });
		expect([...backend.running.keys()]).toContain("t-before");
	});
});

it("git is only asked for the names when a session needs it", async () => {
	const app = await start();
	backend.holds = ["list worktree ids"];

	await app.refresh();
	await app.row(B, linked);
	renameSync(linked, elsewhere);
	await app.refresh();

	expect(backend.held).toEqual([]);
	// An open session goes with its folder, as before.
	expect(app.session(B, linked)).toBeUndefined();
});
