import { renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderApp } from "../helpers/app-hooks";
import { backend } from "../helpers/fake-desktop";
import { readme, text, typeText, useOpenFile } from "../helpers/open-editor";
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
let moved: string;
/** The workspace of the repository at `main`, saved at the folder `linked`. */
let B: string;

beforeEach(async () => {
	backend.reset();
	real = useRealGit();
	[main, linked, moved] = ["B", "f", "f2"].map((name) => join(real.dir, name));
	makeRepository(main, linked);
	B = await real.workspaceAt(linked);
	for (const folder of [main, linked, moved]) {
		backend.files[readme(folder)] = { content: "", mtimeMs: 1 };
	}
});
afterEach(() => real.clean());

const saveAt = (root: string) => {
	const saved = savedWithTerminals(B, root, [main, linked], linked);
	saved.repoId = saved.snapshot.repoId = B.replace("workspace:", "");
	return saved;
};
const start = (root = linked) =>
	renderApp(
		[
			loadedWorkspace(A, [worktree(MAIN_A, true)]),
			dormantWorkspace(saveAt(root)),
		],
		{ useAlso: useOpenFile },
	);
type App = ReturnType<typeof start>;

const repair = () => git(main, "worktree", "repair", moved);
const move = ({ isRepaired }: { isRepaired: boolean }) => {
	renameSync(linked, moved);
	if (isRepaired) repair();
};
const rootsOf = (app: App) => [
	app.entry(B).repository.rootPath,
	real.registry.get(B).rootPath,
];

type Arrive = (app: App) => Promise<void>;
const unloaded: Arrive = async () => {};
const shown: Arrive = async (app) => {
	await app.header(B);
	await app.type(B, linked, `saved ${linked}, and typed`);
};
const withText: Arrive = async (app) => {
	await shown(app);
	await typeText(app, "unsaved");
};
const states: [string, Arrive][] = [
	["not loaded", unloaded],
	["on the screen", shown],
	["on the screen with unsaved text", withText],
];

describe.each(states)(
	"a workspace opened at a linked worktree, %s, whose folder moves by itself",
	(_, arrive) => {
		describe.each([
			["and is repaired", true],
			["and is repaired after the add", false],
		])("%s", (_when, isRepaired) => {
			it.each<[string, (app: App) => Promise<void>]>([
				["", async () => {}],
				[
					", after an add whose listing failed",
					async (app) => {
						real.failOnce("listWorktrees");
						await app.add(moved);
						await app.refresh();
					},
				],
				[
					", after an add whose opening failed",
					async (app) => {
						real.failOnce("openRepository");
						await app.add(moved);
						await app.refresh();
					},
				],
				[
					", after an add whose listing failed and one of the main folder",
					async (app) => {
						real.failOnce("listWorktrees");
						await app.add(moved);
						await app.add(main);
						await app.refresh();
					},
				],
				[", after a refresh", (app) => app.refresh()],
				[", after a load in the background", (app) => app.hydrate(B)],
				[
					", after a click on its header",
					async (app) => {
						await app.header(A);
						await app.header(B);
					},
				],
			])("keeps its session when it is added there%s", async (_what, first) => {
				const app = start();
				await arrive(app);
				const terminals = app.panes(B, linked);
				const typed = arrive === withText ? text() : null;
				move({ isRepaired });

				await first(app);
				await app.add(moved);
				await app.refresh();
				if (!isRepaired) {
					if (typed) {
						expect(app.banner()).toContain(
							`git worktree repair "${moved}" in "${main}"`,
						);
					}
					repair();
					await app.refresh();
				}
				await app.row(B, moved);

				expect(app.session(B, moved)?.note).toBe(
					arrive === unloaded
						? `saved ${linked}`
						: `saved ${linked}, and typed`,
				);
				expect(app.saved(B, main)?.note).toBe(`saved ${main}`);
				expect(app.saved(B, linked)).toBeUndefined();
				expect(rootsOf(app)).toEqual([moved, moved]);
				expect(app.banner()).toBeNull();
				expect(app.hidden()).toEqual([]);
				if (isRepaired || typed) {
					expect(app.panes(B, moved)).toEqual(
						expect.arrayContaining(terminals),
					);
				}
				if (typed) expect(text()).toBe(typed);
			});
		});
	},
);

describe("a workspace opened at a linked worktree whose folder is away", () => {
	it.each<[string, Arrive, (app: App) => Promise<void>, () => string]>([
		["the background", unloaded, (app) => app.hydrate(B), () => linked],
		["its header", unloaded, (app) => app.header(B), () => linked],
		["a refresh", shown, (app) => app.refresh(), () => linked],
		[
			"a refresh behind a link",
			shown,
			(app) => app.refresh(),
			() => join(real.dir, "link"),
		],
	])(
		"is not opened at its main folder by %s, and nothing changes",
		async (_, arrive, act, rootOf) => {
			const root = rootOf();
			if (root !== linked) symlinkSync(linked, root);
			const app = start(root);
			await arrive(app);
			const [before, terminals] = [app.state(B), [...backend.running.keys()]];
			move({ isRepaired: true });

			await act(app);

			expect(app.entry(B).repository.rootPath).toBe(root);
			expect(app.state(B)).toEqual(before);
			expect([...backend.running.keys()]).toEqual(terminals);

			renameSync(moved, linked);
			git(main, "worktree", "repair", linked);
			await app.header(B);
			await app.refresh();
			expect(app.saved(B, linked)?.note).toContain(`saved ${linked}`);
			expect(rootsOf(app)).toEqual([root, root]);
		},
	);

	it.each([
		["not loaded", unloaded, () => `saved ${linked}`],
		["loaded", shown, () => `saved ${linked}, and typed`],
	])(
		"is not taken to its main folder, %s, by a link of another workspace that leads there",
		async (_, arrive, note) => {
			const [other, link] = [join(real.dir, "C"), join(real.dir, "link")];
			makeRepository(other);
			symlinkSync(other, link);
			const app = start();
			await app.add(link);
			await arrive(app);
			move({ isRepaired: true });
			rmSync(link);
			symlinkSync(main, link);

			await app.header(await real.workspaceAt(other));
			await app.refresh();
			await app.header(B);
			await app.refresh();

			expect(app.entry(B).repository.rootPath).toBe(linked);

			await app.add(moved);
			await app.refresh();
			expect(app.saved(B, moved)?.note).toBe(note());
			expect(rootsOf(app)).toEqual([moved, moved]);
		},
	);

	it("is not opened at its main folder by a start, and can be added where it is", async () => {
		move({ isRepaired: true });
		const app = renderApp([]);

		await app.restore(saveAt(linked));
		expect(app.startupError()).not.toBeNull();
		await app.add(moved);

		expect(app.session(B, moved)?.note).toBe(`saved ${linked}`);
		expect(rootsOf(app)).toEqual([moved, moved]);
	});

	it("goes on in its main folder once that is added, if it is gone for good", async () => {
		const app = start();
		await shown(app);
		rmSync(linked, { recursive: true });
		git(main, "worktree", "prune");

		await app.add(main);
		await app.refresh();

		expect(rootsOf(app)).toEqual([main, main]);
		expect(app.saved(B, main)?.note).toBe(`saved ${main}`);
	});
});
