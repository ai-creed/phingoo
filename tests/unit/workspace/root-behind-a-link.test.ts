import { renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PersistedSavedWorkspace } from "../../../shared/models/persisted-workspace-state";
import { buildSavedWorkspace } from "../../../src/features/workspace/logic/workspace-persistence";
import { renderApp } from "../helpers/app-hooks";
import { backend } from "../helpers/fake-desktop";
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
	const message = () => expect.stringContaining(`"${link}"`);
	beforeEach(() => {
		other = join(real.dir, "real", "Other");
		makeRepository(other);
	});

	it.each<[string, (app: App) => Promise<void>, (app: App) => Promise<void>]>([
		["a refresh", shown[1], (app) => app.refresh()],
		["adding the link", shown[1], (app) => app.add(link)],
		["its header", unloaded[1], (app) => app.header(B)],
		["adding the link, unloaded", unloaded[1], (app) => app.add(link)],
	])(
		"%s fails with a message and changes nothing until it leads back",
		async (_, arrive, act) => {
			const app = start(link);
			await arrive(app);
			const [before, active] = [contentOf(app), app.active()];
			linkTo(other);

			await act(app);

			expect(app.failures).toEqual([message()]);
			expect(app.banner()).toEqual(message());
			expect(contentOf(app)).toEqual(before);
			expect(app.active()).toBe(active);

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

	it("the message does not come back with each refresh", async () => {
		const app = start(link);
		await app.header(B);
		linkTo(other);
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
		linkTo(other);
		await app.refresh();
		const before = contentOf(app);

		await app.add(other);

		const added = app.active()!;
		expect(added).not.toBe(B);
		expect(Object.keys(app.state(added)!.sessionsByWorktreeId)).toEqual([
			other,
		]);
		expect(contentOf(app)).toEqual(before);

		await app.add(main);

		expect(app.active()).toBe(B);
		expect(contentOf(app)).toEqual({ ...before, root: main });
		expect(app.banner()).toBeNull();
	});

	it("the other one goes on in its own folder if it is loaded", async () => {
		const app = start(link);
		await app.add(other);
		const id = app.active()!;
		await app.header(B);
		linkTo(other);

		await app.refresh();

		expect(real.registry.get(id).rootPath).toBe(other);
		expect(app.entry(id).repository.rootPath).toBe(other);
		expect(app.failures).toEqual([message()]);
	});

	it("the next start opens it, and the old sessions wait for their worktrees", async () => {
		const saved = saveAt(link);
		linkTo(other);
		const app = renderApp([]);

		await app.restore(saved);

		expect(app.startupError()).toBeNull();
		const id = app.active()!;
		expect(Object.keys(app.state(id)!.sessionsByWorktreeId)).toEqual([other]);
		expect(contentOf(app, id).notes).toEqual({
			[other]: "",
			...notesAt(main, linked),
		});
		expect(backend.rebased).toEqual([]);
	});
});

it("a link that is broken for a moment costs nothing", async () => {
	const app = start(link);
	await shown[1](app);
	const before = contentOf(app);

	rmSync(link);
	await app.refresh();
	expect(contentOf(app)).toEqual(before);

	symlinkSync(main, link);
	await app.refresh();
	expect(contentOf(app)).toEqual(before);
	expect(app.failures).toHaveLength(1);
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
