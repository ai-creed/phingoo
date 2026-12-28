import { realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PersistedSavedWorkspace } from "../../../shared/models/persisted-workspace-state";
import { buildSavedWorkspace } from "../../../src/features/workspace/logic/workspace-persistence";
import { renderApp } from "../helpers/app-hooks";
import { backend, desktopClient } from "../helpers/fake-desktop";
import { makeRepository, useRealGit } from "../helpers/real-git";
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
let link: string;
/** The workspace of the repository at `main`. */
let B: string;

beforeEach(async () => {
	backend.reset();
	real = useRealGit();
	main = join(real.dir, "real", "B");
	linked = join(main, ".worktrees", "f");
	link = join(real.dir, "link");
	makeRepository(main, linked);
	symlinkSync(main, link);
	B = await real.workspaceAt(main);
});
afterEach(() => real.clean());

const linkTo = (target: string) => {
	rmSync(link);
	symlinkSync(target, link);
};
const saveAt = (root: string): PersistedSavedWorkspace => {
	const saved = savedWithTerminals(B, root, [main, linked], main);
	saved.repoId = saved.snapshot.repoId = B.replace("workspace:", "");
	return saved;
};

/** A is on the screen, B in the sidebar as it was saved at `root`. */
const start = (root: string) =>
	renderApp([
		loadedWorkspace(A, [worktree(MAIN_A, true)]),
		dormantWorkspace(saveAt(root)),
	]);
type App = ReturnType<typeof start>;

const states: [string, (app: App) => Promise<void>][] = [
	[
		"on the screen",
		async (app) => {
			await app.header(B);
			await app.row(B, linked);
		},
	],
	["in the background", (app) => app.hydrate(B)],
	["not loaded", async () => {}],
];
const [shown, , unloaded] = states;

/** Everything that the operator has in B, by the ids that it had at first. */
const contentOf = (app: App, id = B) => {
	const entry = app.entry(id);
	const sessions = entry.workspaceState
		? buildSavedWorkspace(id, "", null, entry.workspaceState).snapshot
				.worktreeSessions
		: (entry.persistedSnapshot?.snapshot.worktreeSessions ?? []);
	return {
		root: entry.repository.rootPath,
		notes: Object.fromEntries(
			sessions.map(({ worktreeId, note }) => [worktreeId, note]),
		),
		selected: entry.workspaceState?.selectedWorktreeId,
		terminals: sessions
			.flatMap(({ processSessions }) => processSessions)
			.map(({ terminalSessionId }) => terminalSessionId),
		running: [...backend.running.keys()],
	};
};
const notesAt = (newMain: string, newLinked: string) => ({
	[newMain]: `saved ${main}`,
	[newLinked]: `saved ${linked}`,
});

describe.each<[string, () => string]>([
	["its path", () => main],
	["its path with a slash at the end", () => `${main}/`],
	["a link to its folder", () => link],
	[
		"a path with a link in it",
		() => {
			symlinkSync(join(real.dir, "real"), join(real.dir, "parent"));
			return join(real.dir, "parent", "B");
		},
	],
	[
		"a link to its linked worktree",
		() => {
			linkTo(linked);
			return link;
		},
	],
])("a repository opened at %s", (_, rootOf) => {
	it.each(states)(
		"keeps its sessions %s when its folder is renamed and added again",
		async (_state, arrive) => {
			const app = start(rootOf());
			await arrive(app);
			const before = contentOf(app);
			const newMain = join(real.dir, "real", "N");
			const newLinked = join(newMain, ".worktrees", "f");
			renameSync(main, newMain);

			await app.add(newMain);
			await app.refresh();

			const after = contentOf(app);
			expect(app.failures).toEqual([]);
			expect(after.notes).toEqual(notesAt(newMain, newLinked));
			expect(after.root).toBe(newMain);
			expect(after.running).toEqual(expect.arrayContaining(before.running));
			expect(app.hidden()).toEqual([]);
		},
	);
});

describe("the folder is renamed and the link leads to it again", () => {
	let newMain: string;
	let newLinked: string;
	beforeEach(() => {
		newMain = join(real.dir, "real", "N");
		newLinked = join(newMain, ".worktrees", "f");
	});
	const move = () => {
		renameSync(main, newMain);
		linkTo(newMain);
	};

	it.each<[string, (app: App) => Promise<void>, (app: App) => Promise<void>]>([
		["a refresh", shown[1], (app) => app.refresh()],
		["adding the link", shown[1], (app) => app.add(link)],
		["its header", unloaded[1], (app) => app.header(B)],
		["adding the link, unloaded", unloaded[1], (app) => app.add(link)],
	])("%s keeps the sessions", async (_, arrive, act) => {
		const app = start(link);
		await arrive(app);
		const { running, selected } = contentOf(app);
		move();

		await act(app);
		await app.refresh();

		const after = contentOf(app);
		expect(app.failures).toEqual([]);
		expect(after.root).toBe(link);
		expect(after.notes).toEqual(notesAt(newMain, newLinked));
		expect(after.selected).toBe((selected ?? main).replace(main, newMain));
		expect(after.running).toEqual(expect.arrayContaining(running));
		expect(app.hidden()).toEqual([]);
	});

	it("the next start keeps the sessions, with their terminals and review comments", async () => {
		const saved = saveAt(link);
		saved.snapshot.selectedWorktreeId = linked;
		saved.snapshot.worktreeSessions[1].processSessions[0].terminalSessionId =
			"t-before";
		backend.running.set("t-before", {
			id: "t-before",
			workspaceId: B,
			worktreeId: linked,
		});
		move();
		const app = renderApp([]);

		await app.restore(saved);

		const after = contentOf(app);
		expect(app.startupError()).toBeNull();
		expect(app.banner()).toBeNull();
		expect(after.notes).toEqual(notesAt(newMain, newLinked));
		expect(after.selected).toBe(newLinked);
		expect(app.panes(B, newLinked)).toEqual(["t-before"]);
		expect(after.running).toEqual(["t-before"]);
		expect(backend.rebased).toEqual([{ [main]: newMain, [linked]: newLinked }]);
	});
});

describe("the link leads to another repository", () => {
	let other: string;
	/** The workspace of the repository at `other`. */
	let C: string;
	const message = () => expect.stringContaining(`"${link}"`);
	const rootsOf = (app: App, id = B) => [
		app.entry(id).repository.rootPath,
		real.registry.get(id).rootPath,
	];
	beforeEach(async () => {
		other = join(real.dir, "real", "Other");
		makeRepository(other);
		C = await real.workspaceAt(other);
	});

	it.each<[string, (app: App) => Promise<void>, (app: App) => Promise<void>]>([
		["a refresh", shown[1], (app) => app.refresh()],
		["its header", unloaded[1], (app) => app.header(B)],
		["the background", unloaded[1], (app) => app.hydrate(B)],
	])(
		"%s opens the former one in its own folder and says nothing",
		async (_, arrive, act) => {
			const app = start(link);
			await arrive(app);
			const before = contentOf(app);
			linkTo(other);

			await act(app);

			expect(app.failures).toEqual([]);
			expect(app.banner()).toBeNull();
			expect(rootsOf(app)).toEqual([main, main]);
			expect(contentOf(app).notes).toEqual(before.notes);
			expect(contentOf(app).running).toEqual(
				expect.arrayContaining(before.running),
			);
			expect(app.entry(C)).toBeUndefined();
		},
	);

	it.each(states)(
		"adding the link adds the other one, and the former one (%s) goes on in its own folder",
		async (_, arrive) => {
			const app = start(link);
			await arrive(app);
			const before = contentOf(app);
			linkTo(other);

			await app.add(link);

			expect(app.failures).toEqual([]);
			expect(app.banner()).toBeNull();
			expect(app.active()).toBe(C);
			expect(rootsOf(app, C)).toEqual([link, link]);
			expect(Object.keys(app.state(C)!.sessionsByWorktreeId)).toEqual([other]);
			expect(rootsOf(app)).toEqual([main, main]);
			expect(contentOf(app)).toEqual({ ...before, root: main });
			expect(backend.rebased).toEqual([]);
		},
	);

	it.each(states)(
		"adding the link does not wait for the folder of the former one (%s)",
		async (_, arrive) => {
			const app = start(link);
			await arrive(app);
			const before = contentOf(app);
			linkTo(other);
			const { openRepository } = desktopClient.workspace;
			const open = vi.mocked(openRepository).getMockImplementation()!;
			let answer = () => {};
			const answers = new Promise<void>((resolve) => (answer = resolve));
			vi.mocked(openRepository).mockImplementation(async (path) => {
				if (path === main) await answers;
				return open(path);
			});

			await app.add(link);
			await app.type(C, other, "typed meanwhile");
			await app.refresh();

			expect(app.failures).toEqual([]);
			expect(app.active()).toBe(C);
			expect(rootsOf(app, C)).toEqual([link, link]);
			expect(contentOf(app, C).notes).toEqual({ [other]: "typed meanwhile" });
			expect(contentOf(app)).toEqual({ ...before, running: expect.anything() });
			expect(contentOf(app).running).toEqual(
				expect.arrayContaining(before.running),
			);

			await app.does(() => answer());

			expect(app.failures).toEqual([]);
			expect(app.banner()).toBeNull();
			expect(rootsOf(app)).toEqual([main, main]);
			expect(rootsOf(app, C)).toEqual([link, link]);
			expect(contentOf(app).notes).toEqual(before.notes);
			expect(contentOf(app, C).notes).toEqual({ [other]: "typed meanwhile" });
			expect(backend.rebased).toEqual([]);
		},
	);

	describe("and the folder of the former one is gone", () => {
		let away: string;
		const leadElsewhere = () => {
			renameSync(main, away);
			linkTo(other);
		};
		beforeEach(() => {
			away = join(real.dir, "real", "Away");
		});

		it.each<[string, (app: App) => Promise<void>, (app: App) => Promise<void>]>(
			[
				["a refresh", shown[1], (app) => app.refresh()],
				["its header", unloaded[1], (app) => app.header(B)],
			],
		)(
			"%s fails with a message and changes nothing until it is back",
			async (_, arrive, act) => {
				const app = start(link);
				await arrive(app);
				const [before, active] = [contentOf(app), app.active()];
				leadElsewhere();

				await act(app);

				expect(app.failures).toEqual([message()]);
				expect(app.banner()).toEqual(message());
				expect(contentOf(app)).toEqual(before);
				expect(app.active()).toBe(active);
				expect(app.entry(C)).toBeUndefined();

				renameSync(away, main);
				linkTo(main);
				await act(app);

				expect(app.failures).toHaveLength(1);
				expect(app.banner()).toBeNull();
				expect(app.active()).toBe(B);
				expect(contentOf(app).notes).toEqual(before.notes);
				expect(contentOf(app).running).toEqual(
					expect.arrayContaining(before.running),
				);
			},
		);

		it.each(states)(
			"adding the link adds the other one, and the former one (%s) says why it waits",
			async (_, arrive) => {
				const app = start(link);
				await arrive(app);
				const before = contentOf(app);
				leadElsewhere();

				await app.add(link);

				expect(app.failures).toEqual([]);
				expect(app.banner()).toEqual(message());
				expect(app.active()).toBe(C);
				expect(contentOf(app, C).notes).toEqual({ [other]: "" });
				expect(contentOf(app)).toEqual({
					...before,
					running: expect.arrayContaining(before.running),
				});

				await app.add(away);

				expect(app.banner()).toBeNull();
				expect(rootsOf(app)).toEqual([away, away]);
				expect(contentOf(app).notes).toEqual(
					notesAt(away, join(away, ".worktrees", "f")),
				);
			},
		);

		it("the message does not come back with each refresh", async () => {
			const app = start(link);
			await app.header(B);
			leadElsewhere();
			await app.refresh();
			expect(app.banner()).toEqual(message());

			await app.dismissBanner();
			await app.refresh();
			await app.refresh();

			expect(app.banner()).toBeNull();
		});

		it("both repositories can be added at their own folders", async () => {
			const app = start(link);
			await app.header(B);
			leadElsewhere();
			await app.refresh();
			const before = contentOf(app);

			await app.add(other);

			expect(app.active()).toBe(C);
			expect(Object.keys(app.state(C)!.sessionsByWorktreeId)).toEqual([other]);
			expect(contentOf(app)).toEqual(before);

			await app.add(away);

			expect(app.active()).toBe(B);
			expect(contentOf(app).root).toBe(away);
			expect(contentOf(app).notes).toEqual(
				notesAt(away, join(away, ".worktrees", "f")),
			);
			expect(app.banner()).toBeNull();
		});

		it("the next start opens the other one, and the old sessions wait for their worktrees", async () => {
			const saved = saveAt(link);
			leadElsewhere();
			const app = renderApp([]);

			await app.restore(saved);

			expect(app.startupError()).toBeNull();
			expect(app.active()).toBe(C);
			expect(Object.keys(app.state(C)!.sessionsByWorktreeId)).toEqual([other]);
			expect(contentOf(app, C).notes).toEqual({
				[other]: "",
				...notesAt(main, linked),
			});
			expect(backend.rebased).toEqual([]);
		});
	});

	it.each<[string, (app: App) => Promise<void>, (app: App) => Promise<void>]>([
		["a refresh", shown[1], (app) => app.refresh()],
		["its header", unloaded[1], (app) => app.header(B)],
		["adding the link", unloaded[1], (app) => app.add(link)],
	])(
		"%s keeps two workspaces apart whose links have changed places",
		async (_, arrive, act) => {
			const second = join(real.dir, "second");
			symlinkSync(other, second);
			const app = start(link);
			await app.add(second);
			await app.type(C, other, "of the other one");
			await arrive(app);
			const [ofB, ofC] = [contentOf(app), contentOf(app, C)];
			linkTo(other);
			rmSync(second);
			symlinkSync(main, second);

			await act(app);

			expect(app.failures).toEqual([]);
			expect(rootsOf(app)).toEqual([main, main]);
			const [root, inMain] = rootsOf(app, C);
			expect(inMain).toBe(root);
			expect(realpathSync(root)).toBe(other);
			expect(contentOf(app).notes).toEqual(ofB.notes);
			expect(contentOf(app, C).notes).toEqual(ofC.notes);
			expect(backend.rebased).toEqual([]);
		},
	);

	it("the next start opens the former one in its own folder", async () => {
		const saved = saveAt(link);
		linkTo(other);
		const app = renderApp([]);

		await app.restore(saved);

		expect(app.startupError()).toBeNull();
		expect(app.active()).toBe(B);
		expect(rootsOf(app)).toEqual([main, main]);
		expect(contentOf(app).notes).toEqual(notesAt(main, linked));
	});

	it.each<[string, (app: App) => Promise<void>, (app: App) => Promise<void>]>([
		["a refresh", shown[1], (app) => app.refresh()],
		["its header", unloaded[1], (app) => app.header(B)],
		["the background", unloaded[1], (app) => app.hydrate(B)],
		[
			"adding the link, whose listing fails",
			unloaded[1],
			async (app) => {
				vi.spyOn(
					desktopClient.repository,
					"listWorktrees",
				).mockRejectedValueOnce(new Error("busy"));
				await app.add(link);
			},
		],
	])(
		"the other one keeps its root and its sessions if it is loaded, through %s and after the link leads back",
		async (_, arrive, act) => {
			const app = start(link);
			await app.add(other);
			await app.type(C, other, "of the other one");
			await app.header(A);
			await arrive(app);
			const [ofB, ofC] = [contentOf(app), contentOf(app, C)];
			linkTo(other);

			await act(app);
			expect(rootsOf(app, C)).toEqual([other, other]);

			linkTo(main);
			await app.header(B);
			await app.header(C);
			await app.refresh();

			expect(rootsOf(app, C)).toEqual([other, other]);
			expect(contentOf(app, C)).toEqual({ ...ofC, running: expect.anything() });
			expect(contentOf(app).notes).toEqual(ofB.notes);
			expect(backend.rebased).toEqual([]);
		},
	);
});

it("a link that is broken for a moment costs nothing", async () => {
	const app = start(link);
	await shown[1](app);
	const before = contentOf(app);

	rmSync(link);
	await app.refresh();
	expect(contentOf(app)).toEqual({ ...before, root: main });

	symlinkSync(main, link);
	await app.refresh();
	expect(contentOf(app)).toEqual({ ...before, root: main });
	expect(app.failures).toEqual([]);
});

describe("a repository that is deleted and cloned again at the same path", () => {
	const cloneAgain = () => {
		rmSync(main, { recursive: true });
		makeRepository(main, linked);
	};

	it.each<[string, () => string, (app: App) => Promise<void>]>([
		["a refresh", () => main, (app) => app.refresh()],
		["a refresh, behind a link", () => link, (app) => app.refresh()],
		["an add", () => main, (app) => app.add(main)],
		["an add, behind a link", () => link, (app) => app.add(link)],
	])("keeps its sessions through %s", async (_, rootOf, act) => {
		const app = start(rootOf());
		await shown[1](app);
		const before = contentOf(app);
		cloneAgain();

		await act(app);
		await app.refresh();

		expect(app.failures).toEqual([]);
		expect(contentOf(app)).toEqual(before);
	});

	it.each<[string, () => string]>([
		["its path", () => main],
		["a link", () => link],
	])("keeps its sessions at the next start, opened at %s", async (_, root) => {
		const saved = saveAt(root());
		cloneAgain();
		const app = renderApp([]);

		await app.restore(saved);

		expect(app.startupError()).toBeNull();
		expect(contentOf(app, app.active()!).notes).toEqual(notesAt(main, linked));
	});

	it.each<[string, () => string]>([
		["its path", () => main],
		["a link", () => link],
	])(
		"keeps its sessions when it is loaded later, opened at %s",
		async (_, root) => {
			const app = start(root());
			cloneAgain();

			await app.header(B);

			expect(app.failures).toEqual([]);
			expect(contentOf(app, app.active()!).notes).toEqual(
				notesAt(main, linked),
			);
		},
	);
});
