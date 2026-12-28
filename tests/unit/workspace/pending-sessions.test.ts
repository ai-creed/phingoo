import { beforeEach, describe, expect, it } from "vitest";
import type { AutoRunRow } from "../../../shared/contracts/auto-runs";
import { renderApp } from "../helpers/app-hooks";
import { backend } from "../helpers/fake-desktop";
import {
	dormantWorkspace,
	savedWithTerminals,
	worktree,
} from "../helpers/saved-workspace";
import { makeRow } from "../plugins/helpers/make-auto-run-json";

const A = "workspace:A";
const B = "workspace:B";
const MAIN_A = "/repos/A";
const MAIN_B = "/repos/B";
const LINKED = "/work/linked";

beforeEach(() => backend.reset());

const trees = (main: string, ...linked: string[]) => [
	worktree(main, true),
	...linked.map((id) => worktree(id, false)),
];

/** Saved with a note and one pane per session, both named after `name`. */
function saved(name: string, workspaceId: string, main: string) {
	const workspace = savedWithTerminals(workspaceId, main, [main, LINKED], main);
	for (const session of workspace.snapshot.worktreeSessions) {
		session.note = `${name}'s note`;
		session.processSessions[0].id = `${name}:${session.worktreeId}`;
	}
	return workspace;
}

describe("two workspaces that saved a session at one path", () => {
	/** The folder was B's when B was saved, and is A's now. */
	const start = (rows: AutoRunRow[] = []) => {
		backend.folders = { [MAIN_A]: A, [MAIN_B]: B };
		backend.worktrees = { [A]: trees(MAIN_A, LINKED), [B]: trees(MAIN_B) };
		const ofA = saved("A", A, MAIN_A);
		if (rows.length > 0) ofA.snapshot.worktreeSessions[1].processSessions = [];
		return renderApp(
			[dormantWorkspace(ofA), dormantWorkspace(saved("B", B, MAIN_B))],
			{ rows },
		);
	};
	type App = ReturnType<typeof start>;
	const loads = {
		"A in the background": (app: App) => app.hydrate(A),
		"B in the background": (app: App) => app.hydrate(B),
		"A by a click": (app: App) => app.header(A),
		"B by a click": (app: App) => app.header(B),
	};
	const orders: [keyof typeof loads, keyof typeof loads][] = [
		["A in the background", "B in the background"],
		["B in the background", "A in the background"],
		["A by a click", "B in the background"],
		["B in the background", "A by a click"],
		["B by a click", "A by a click"],
		["A by a click", "B by a click"],
	];

	describe.each(orders)("loaded: %s, then %s", (first, second) => {
		it("each saves its own", async () => {
			const app = start();
			await loads[first](app);
			await loads[second](app);

			expect(app.saved(A, LINKED)?.note).toBe("A's note");
			expect(app.saved(B, LINKED)?.note).toBe("B's note");
		});

		it.each([
			["after both loads", false],
			["between them", true],
		])("each has its own when A's is opened %s", async (_when, between) => {
			const app = start();
			await loads[first](app);
			if (between) await app.row(A, LINKED);
			await loads[second](app);
			await app.row(A, LINKED);

			expect(app.session(A, LINKED)).toMatchObject({
				note: "A's note",
				processSessionIds: [`A:${LINKED}`],
			});
			expect(app.panes(A, LINKED)).toEqual([expect.any(String)]);
			expect(app.saved(A, LINKED)?.note).toBe("A's note");
			expect(app.saved(B, LINKED)?.note).toBe("B's note");
			expect(app.hidden()).toEqual([]);
		});
	});

	it("a marked row without terminals opens its run, whatever the other saved", async () => {
		const row = makeRow({
			workspace: { workspaceId: A, name: "A", worktreeId: LINKED },
		});
		const app = start([row]);
		await app.header(A);
		await app.hydrate(B);

		await app.row(A, LINKED);

		expect(app.openedRuns).toEqual([row.run.id]);
		expect(app.state(A)?.selectedWorktreeId).toBe(MAIN_A);
	});
});

describe("a session ends with its worktree", () => {
	const REUSED = `${MAIN_B}/.worktrees/run`;
	const row = makeRow({
		workspace: { workspaceId: B, name: "B", worktreeId: REUSED },
	});
	const start = (...listed: string[]) => {
		backend.folders = { [MAIN_B]: B };
		backend.worktrees = { [B]: trees(MAIN_B, ...listed) };
		const ofB = savedWithTerminals(B, MAIN_B, [MAIN_B, REUSED], MAIN_B);
		const [, reused] = ofB.snapshot.worktreeSessions;
		reused.title = "saved title";
		// Running from before a reload of the window, if at all.
		reused.processSessions[0].terminalSessionId = "t-before";
		return renderApp([dormantWorkspace(ofB)], { rows: [row] });
	};
	type App = ReturnType<typeof start>;
	const refreshTo = async (app: App, ...listed: string[]) => {
		backend.worktrees = { [B]: trees(MAIN_B, ...listed) };
		await app.refresh();
	};
	const goes = {
		"removed in the app": (app: App) => app.removeWorktree(REUSED),
		"found gone by a refresh": (app: App) => refreshTo(app),
	};
	const comes = {
		"made in the app": (app: App) => app.createWorktree("run"),
		"found by a refresh": (app: App) => refreshTo(app, REUSED),
	};
	const isOpened = { opened: true, "not opened": false };
	const keys = <T extends object>(of: T) => Object.keys(of) as (keyof T)[];

	it.each(
		keys(isOpened).flatMap((opened) =>
			keys(goes).flatMap((go) =>
				keys(comes).map((come) => [opened, go, come] as const),
			),
		),
	)(
		"%s, %s: a worktree %s at its path starts empty",
		async (opened, go, come) => {
			const app = start(REUSED);
			await app.header(B);
			if (isOpened[opened]) await app.row(B, REUSED);
			await app.row(B, MAIN_B);
			await goes[go](app);
			expect(app.saved(B, REUSED)).toBeUndefined();
			const started = backend.created.length;

			await comes[come](app);
			await app.row(B, MAIN_B);
			await app.row(B, REUSED);

			expect(app.openedRuns).toEqual([row.run.id]);
			expect(app.state(B)?.selectedWorktreeId).toBe(MAIN_B);
			expect(app.session(B, REUSED)).toMatchObject({
				title: "",
				note: "",
				processSessionIds: [],
			});
			expect(app.saved(B, REUSED)).toMatchObject({
				title: "",
				note: "",
				processSessions: [],
			});
			expect(backend.created).toHaveLength(started);
			expect(app.hidden()).toEqual([]);
		},
	);

	it.each([
		["opened", "has started", false, false],
		["opened", "is still starting", false, true],
		["given another shell", "has started", true, false],
		["given another shell", "is still starting", true, true],
	])(
		"%s while its worktree is being removed, with a terminal that %s: it ends",
		async (_what, _state, isOpen, isStarting) => {
			const app = start(REUSED);
			await app.header(B);
			if (isOpen) await app.row(B, REUSED);
			backend.holds = ["remove worktree"];
			await app.removeWorktree(REUSED);

			backend.holds = isStarting ? ["create terminal"] : [];
			await (isOpen ? app.addShell() : app.row(B, REUSED));
			while (backend.held.length > 0) await app.release();

			expect(app.session(B, REUSED)).toBeUndefined();
			expect([...backend.running.keys()]).toEqual(app.panes(B, MAIN_B));
		},
	);

	it.each(keys(goes))(
		"not opened since the window was reloaded, %s: its terminals end",
		async (go) => {
			const app = start(REUSED);
			await app.header(B);
			backend.running.set("t-before", {
				id: "t-before",
				workspaceId: B,
				worktreeId: REUSED,
			});

			await goes[go](app);

			expect([...backend.running.keys()]).toEqual(app.panes(B, MAIN_B));
		},
	);

	it.each([
		["is loaded", true],
		["is not loaded yet", false],
	])(
		"a workspace that %s is removed after the window was reloaded: its terminals end",
		async (_, isLoaded) => {
			const app = start(REUSED);
			if (isLoaded) await app.header(B);
			backend.running.set("t-before", {
				id: "t-before",
				workspaceId: B,
				worktreeId: REUSED,
			});

			await app.remove(B);

			expect([...backend.running.keys()]).toEqual([]);
		},
	);

	it("a removal that fails leaves a session that is not opened as it is", async () => {
		const app = start(REUSED);
		await app.header(B);
		const before = app.saved(B, REUSED);
		backend.fails = ["remove worktree"];

		await app.removeWorktree(REUSED);

		expect(app.saved(B, REUSED)).toEqual(before);
		await app.row(B, REUSED);
		expect(app.session(B, REUSED)?.note).toBe(`saved ${REUSED}`);
		expect(app.panes(B, REUSED)).toEqual(["t2"]);
	});

	it("a removal that fails closes the panes of an open session, and only those", async () => {
		const app = start(REUSED);
		await app.header(B);
		await app.row(B, REUSED);
		await app.type(B, REUSED, "typed");
		backend.fails = ["remove worktree"];

		await app.removeWorktree(REUSED);

		expect(app.session(B, REUSED)).toMatchObject({
			title: "saved title",
			note: "typed",
			processSessionIds: [],
		});
		expect([...backend.running.keys()]).toEqual(app.panes(B, MAIN_B));
	});

	it("one whose worktree was missing at the load waits for it, once", async () => {
		const app = start();
		await app.header(B);
		await refreshTo(app);
		expect(app.saved(B, REUSED)?.note).toBe(`saved ${REUSED}`);

		await refreshTo(app, REUSED);
		expect(app.saved(B, REUSED)?.note).toBe(`saved ${REUSED}`);

		await refreshTo(app);
		expect(app.saved(B, REUSED)).toBeUndefined();
	});
});

describe("title and note of a session that is not opened yet", () => {
	const row = makeRow({
		workspace: { workspaceId: B, name: "B", worktreeId: LINKED },
	});
	const start = () => {
		backend.folders = { [MAIN_B]: B };
		backend.worktrees = { [B]: trees(MAIN_B, LINKED) };
		const ofB = savedWithTerminals(B, MAIN_B, [MAIN_B, LINKED], MAIN_B);
		const [, linked] = ofB.snapshot.worktreeSessions;
		linked.title = "saved title";
		linked.note = "saved note";
		linked.processSessions = [];
		linked.reviewMode = "changes";
		return renderApp([dormantWorkspace(ofB)], { rows: [row] });
	};
	type App = ReturnType<typeof start>;
	const loads = {
		"by a click": (app: App) => app.header(B),
		"in the background": (app: App) => app.hydrate(B),
	};
	const changes: [string, (app: App) => Promise<unknown>, object][] = [
		["nothing", async () => {}, { title: "saved title", note: "saved note" }],
		[
			"a rename",
			(app) => app.rename(B, LINKED, "new title"),
			{ title: "new title", note: "saved note" },
		],
		[
			"an agent's note",
			(app) => app.askForNote(LINKED, "from the agent"),
			{
				title: "saved title",
				note: expect.stringMatching(
					/^saved note\n\n## T .*\n\nfrom the agent$/s,
				),
			},
		],
	];

	describe.each(Object.entries(loads))("loaded %s", (_way, load) => {
		it.each(changes)(
			"are shown, saved and opened as they are after %s",
			async (_change, make, expected) => {
				const app = start();
				await load(app);
				await make(app);

				expect(app.session(B, LINKED)).toMatchObject(expected);
				expect(app.saved(B, LINKED)).toMatchObject({
					...expected,
					reviewMode: "changes",
				});

				await app.header(B);
				await app.select(B, LINKED);
				expect(app.session(B, LINKED)).toMatchObject({
					...expected,
					reviewMode: "changes",
				});
				expect(app.saved(B, LINKED)).toMatchObject(expected);
			},
		);
	});

	it("an agent reads the saved note", async () => {
		const app = start();
		await app.header(B);

		expect(await app.askForNote(LINKED)).toMatchObject({
			ok: true,
			note: "saved note",
		});
	});

	it("a renamed row of a run still opens the run", async () => {
		const app = start();
		await app.header(B);
		await app.rename(B, LINKED, "new title");

		await app.row(B, LINKED);

		expect(app.openedRuns).toEqual([row.run.id]);
		expect(app.state(B)?.selectedWorktreeId).toBe(MAIN_B);
	});

	it("come back with a worktree that was missing at the load", async () => {
		const app = start();
		backend.worktrees = { [B]: trees(MAIN_B) };
		await app.header(B);
		expect(app.saved(B, LINKED)).toMatchObject({
			title: "saved title",
			note: "saved note",
		});

		backend.worktrees = { [B]: trees(MAIN_B, LINKED) };
		await app.refresh();

		expect(app.session(B, LINKED)).toMatchObject({
			title: "saved title",
			note: "saved note",
		});
	});
});

it("what waited in a removed workspace does not come back with another one", async () => {
	backend.folders = { [MAIN_A]: A, [MAIN_B]: B };
	backend.worktrees = { [A]: trees(MAIN_A), [B]: trees(MAIN_B, LINKED) };
	const app = renderApp([
		dormantWorkspace(savedWithTerminals(A, MAIN_A, [MAIN_A], MAIN_A)),
		dormantWorkspace(saved("B", B, MAIN_B)),
	]);
	await app.header(A);
	await app.hydrate(B);
	await app.remove(B);
	backend.worktrees = { [A]: trees(MAIN_A, LINKED) };

	await app.refresh();
	await app.row(A, LINKED);

	expect(app.session(A, LINKED)).toMatchObject({
		note: "",
		processSessionIds: [],
	});
	expect(app.saved(A, LINKED)?.note).toBe("");
});
