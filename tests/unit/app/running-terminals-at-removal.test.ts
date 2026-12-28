import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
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
const B = "workspace:B";
const MAIN_A = "/repos/A";
const [MAIN, LINKED] = ["/repos/B", "/repos/B/.worktrees/f"];
const [NEW_MAIN, NEW_LINKED] = ["/new/B", "/new/B/.worktrees/f"];

const list = (...ids: string[]) =>
	ids.map((id, index) => worktree(id, index === 0));

/** Runs since before the window was reloaded. */
const runsIn = (workspaceId: string, worktreeId: string, id: string) =>
	backend.running.set(id, { id, workspaceId, worktreeId });

beforeEach(() => {
	backend.reset();
	backend.folders = { [MAIN_A]: A, [MAIN]: B };
	backend.worktrees = { [A]: list(MAIN_A), [B]: list(MAIN, LINKED) };
	runsIn(A, MAIN_A, "t-of-A");
});

/** A is on the screen. The session of LINKED was saved with `terminalId`. */
function start(terminalId: string | null = null) {
	const saved = savedWithTerminals(B, MAIN, [MAIN, LINKED], MAIN);
	const [pane] = saved.snapshot.worktreeSessions[1].processSessions;
	pane.terminalSessionId = terminalId;
	pane.label = "claude";
	return renderApp([
		loadedWorkspace(A, backend.worktrees[A]),
		dormantWorkspace(saved),
	]);
}
type App = ReturnType<typeof start>;

const ofB = () =>
	[...backend.running.values()]
		.filter(({ workspaceId }) => workspaceId === B)
		.map(({ id }) => id);
const moveFolder = async (app: App) => {
	backend.folders = { [MAIN_A]: A, [NEW_MAIN]: B };
	backend.worktrees[B] = list(NEW_MAIN, NEW_LINKED);
	await app.add(NEW_MAIN);
};

describe("a workspace is removed", () => {
	const loads = (app: App) => app.hydrate(B);
	const cases: [string, number, () => Promise<App>][] = [
		[
			"a terminal in an open session",
			1,
			async () => {
				const app = start();
				await app.header(B);
				await app.header(A);
				return app;
			},
		],
		[
			"a terminal behind a session that is not opened yet",
			1,
			async () => {
				runsIn(B, LINKED, "t-before");
				const app = start("t-before");
				await loads(app);
				return app;
			},
		],
		[
			"a terminal of a workspace that is not loaded yet",
			1,
			async () => {
				runsIn(B, LINKED, "t-before");
				return start("t-before");
			},
		],
		[
			"a terminal that no pane shows",
			1,
			async () => {
				runsIn(B, LINKED, "t-floating");
				const app = start();
				await loads(app);
				return app;
			},
		],
		[
			"all of these",
			3,
			async () => {
				runsIn(B, LINKED, "t-before");
				runsIn(B, LINKED, "t-floating");
				const app = start("t-before");
				await app.header(B);
				await app.header(A);
				return app;
			},
		],
	];

	it.each(cases)("with %s: it asks first", async (_, count, arrive) => {
		const app = await arrive();
		const running = ofB();
		expect(running).toHaveLength(count);
		const before = app.entry(B);

		await app.remove(B, false);

		expect(app.questions).toEqual([
			`"B" has ${count} active terminal(s). Remove it and stop all running terminals?`,
		]);
		expect(app.entry(B)).toEqual(before);
		expect(ofB()).toEqual(running);

		await app.remove(B);

		expect(app.entry(B)).toBeUndefined();
		expect([...backend.running.keys()]).toEqual(["t-of-A"]);
	});

	it.each<[string, () => Promise<App>]>([
		["names of an earlier run of the app", async () => start("t-gone")],
		[
			"the same, loaded",
			async () => {
				const app = start("t-gone");
				await loads(app);
				return app;
			},
		],
		[
			"a pane whose terminal has ended",
			async () => {
				const app = start();
				await app.header(B);
				await app.dispatch(B, {
					type: "session/updateProcessStatus",
					processId: app.processes(B)[0].id,
					status: "exited",
					exitCode: 0,
				});
				backend.running.delete("t1");
				return app;
			},
		],
	])("with nothing but %s: it asks nothing", async (_, arrive) => {
		const app = await arrive();

		await app.remove(B);

		expect(app.questions).toEqual([]);
		expect(app.entry(B)).toBeUndefined();
	});

	it("counts every terminal that is named when the main process cannot list them", async () => {
		runsIn(B, LINKED, "t-before");
		const app = start("t-before");
		await app.header(B);
		await app.header(A);
		backend.fails = ["list terminals"];

		await app.remove(B);

		expect(app.questions).toEqual([expect.stringContaining("has 2 active")]);
		expect(ofB()).toEqual([]);
	});

	it("also ends a pane that was opened while the terminals were listed", async () => {
		const app = start();
		await app.header(B);
		backend.holds = ["list terminals"];
		await app.remove(B);
		await app.addShell();
		expect(app.questions).toEqual([]);

		await app.release();

		expect(app.questions).toEqual([expect.stringContaining("has 2 active")]);
		expect(ofB()).toEqual([]);
	});

	it.each([
		["goes with all that runs in it by then", true],
		["stays as it is by then", false],
	])(
		"when it was added again, moved, while the terminals were listed, it %s",
		async (_, answer) => {
			const app = start();
			await app.header(B);
			backend.holds = ["list terminals"];
			await app.remove(B, answer);
			await moveFolder(app);
			await app.addShell();

			await app.release();

			expect(app.questions).toEqual([expect.stringContaining("has 2 active")]);
			expect(app.entry(B)?.repository.rootPath).toBe(
				answer ? undefined : NEW_MAIN,
			);
			expect(ofB()).toHaveLength(answer ? 0 : 2);
		},
	);

	it("does so only once, however often it is asked for", async () => {
		const app = start();
		await app.header(B);
		backend.holds = ["list terminals"];
		await app.remove(B);
		await app.remove(B);
		backend.holds = [];

		await app.release();
		await app.release();

		expect(app.questions).toHaveLength(1);
		expect(app.entry(B)).toBeUndefined();
	});
});

describe("a worktree is removed", () => {
	it("names every terminal in it, by the place of its pane", async () => {
		runsIn(B, LINKED, "t-before");
		runsIn(B, NEW_LINKED, "t-floating");
		const app = start("t-before");
		await app.header(B);
		await moveFolder(app);

		await app.askToRemoveWorktree(NEW_LINKED);

		expect(app.namedInDialog()).toEqual(["claude", "terminal"]);
	});

	it("does not name one that has moved away from there", async () => {
		const app = start();
		await app.header(B);
		await app.row(B, LINKED);
		await moveFolder(app);
		// A new worktree in the folder where the terminal was started.
		backend.worktrees[B] = [...backend.worktrees[B], worktree(LINKED, false)];
		await app.refresh();

		await app.askToRemoveWorktree(LINKED);

		expect(app.namedInDialog()).toEqual([]);
	});

	it("names what opens and ends while the dialog is there", async () => {
		const app = start();
		await app.header(B);
		await app.row(B, LINKED);
		await app.askToRemoveWorktree(LINKED);
		expect(app.namedInDialog()).toEqual(["claude"]);

		await app.addShell();
		expect(app.namedInDialog()).toEqual(["claude", "shell 1"]);
		await app.close(app.processes(B).at(-1)!.id);
		expect(app.namedInDialog()).toEqual(["claude"]);
		await app.dispatch(B, {
			type: "session/updateProcessStatus",
			processId: app.processes(B).at(-1)!.id,
			status: "exited",
			exitCode: 0,
		});
		expect(app.namedInDialog()).toEqual([]);
	});

	it("stops all of them, and only them", async () => {
		runsIn(B, LINKED, "t-before");
		runsIn(B, LINKED, "t-floating");
		const app = start("t-before");
		await app.header(B);

		await app.removeWorktree(LINKED);

		expect(app.session(B, LINKED)).toBeUndefined();
		expect(ofB()).toEqual(app.panes(B, MAIN));
	});

	it("cannot be confirmed before the dialog can name them", async () => {
		const app = start();
		await app.header(B);
		await app.row(B, LINKED);
		backend.holds = ["list terminals"];
		await app.askToRemoveWorktree(LINKED);
		await expect(app.confirmRemoval()).rejects.toThrow("the button is off");
		backend.holds = [];

		await app.release();
		expect(app.namedInDialog()).toEqual(["claude"]);
		await app.confirmRemoval();
		expect(app.session(B, LINKED)).toBeUndefined();
	});

	it("closes the panes at once, and also stops what has started since the dialog opened", async () => {
		const app = start();
		await app.header(B);
		await app.row(B, LINKED);
		await app.askToRemoveWorktree(LINKED);
		runsIn(B, LINKED, "t-floating");
		backend.holds = ["list terminals"];

		await app.confirmRemoval();
		expect(app.panes(B, LINKED)).toEqual([]);

		await app.release();
		expect(app.session(B, LINKED)).toBeUndefined();
		expect(ofB()).toEqual(app.panes(B, MAIN));
	});

	it.each(["remove worktree", "list terminals"] as const)(
		"also ends a pane that is opened while it waits for: %s",
		async (call) => {
			const app = start();
			await app.header(B);
			await app.row(B, LINKED);
			await app.askToRemoveWorktree(LINKED);
			backend.holds = [call];
			await app.confirmRemoval();
			await app.addShell();
			expect(app.panes(B, LINKED)).toHaveLength(1);

			await app.release();

			expect(app.session(B, LINKED)).toBeUndefined();
			expect(ofB()).toEqual(app.panes(B, MAIN));
		},
	);

	it("keeps those that no open pane shows when git refuses", async () => {
		runsIn(B, LINKED, "t-before");
		runsIn(B, LINKED, "t-floating");
		const app = start("t-before");
		await app.header(B);
		backend.fails = ["remove worktree"];

		await app.removeWorktree(LINKED);

		expect(ofB()).toEqual(expect.arrayContaining(["t-before", "t-floating"]));
	});

	it.each<[string, string[], string[]]>([
		[
			"stops all of them when only its branch cannot be deleted",
			["checkout", "-q", "--detach"],
			[],
		],
		[
			"keeps those that no open pane shows when it is locked",
			["worktree", "lock", "."],
			["t-floating"],
		],
	])("%s, with real git", async (_, change, left) => {
		const real = useRealGit();
		try {
			const main = join(real.dir, "B");
			const linked = join(real.dir, "f");
			makeRepository(main, linked);
			const id = await real.workspaceAt(main);
			const app = renderApp([
				dormantWorkspace(savedWithTerminals(id, main, [main, linked], linked)),
			]);
			await app.header(id);
			runsIn(id, linked, "t-floating");
			git(linked, ...change);

			await app.removeWorktree(linked);

			expect(existsSync(linked)).toBe(left.length > 0);
			expect(app.hidden()).toEqual(expect.arrayContaining(left));
			expect(backend.running.has("t-floating")).toBe(left.length > 0);
			expect(app.panes(id, linked)).toEqual([]);
			app.unmount();
		} finally {
			real.clean();
		}
	});
});
