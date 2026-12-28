import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	renameSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorktreeService } from "../../../services/worktrees/worktree-service";
import type { PersistedSavedWorkspace } from "../../../shared/models/persisted-workspace-state";
import type { ProcessSession } from "../../../shared/models/process-session";
import { buildSavedWorkspace } from "../../../src/features/workspace/logic/workspace-persistence";
import { renderApp } from "../helpers/app-hooks";
import { everyOrder } from "../helpers/every-order";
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

type App = ReturnType<typeof renderApp>;

/** A is on the screen, B is in the sidebar as it was saved. */
function launch(saved: PersistedSavedWorkspace): App {
	backend.folders[MAIN_A] = A;
	backend.worktrees[A] = [worktree(MAIN_A, true)];
	return renderApp([
		loadedWorkspace(A, backend.worktrees[A]),
		dormantWorkspace(saved),
	]);
}

const savedNow = (app: App) => {
	const { rootPath, repoId } = app.entry(B).repository;
	return buildSavedWorkspace(B, rootPath, repoId, app.state(B)!);
};

beforeEach(() => backend.reset());

describe("a repository renamed on disk, whose linked worktrees git finds only after a repair", () => {
	let dir: string;
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	const git = (cwd: string, ...args: string[]) =>
		execFileSync(
			"git",
			["-c", "user.name=test", "-c", "user.email=test@example.com", ...args],
			{ cwd, stdio: "ignore" },
		);
	/** The backend lists what the app's own service reads from git. */
	const readFromGit = async (root: string) => {
		const service = new WorktreeService();
		const repository = await service.setRepositoryRoot(root);
		backend.worktrees[B] = await service.listWorktrees(repository);
	};
	// Not in .worktrees: the service repairs what lies directly in there itself.
	const pathsIn = (root: string) => [
		root,
		join(root, "trees", "opened"),
		join(root, "trees", "unopened"),
	];

	it.each([
		["", false],
		[", also after a restart of the app", true],
	])("gets both sessions back as they were%s", async (_when, restarts) => {
		dir = realpathSync(mkdtempSync(join(tmpdir(), "renamed-")));
		const [main, opened, unopened] = pathsIn(join(dir, "B"));
		mkdirSync(main);
		git(main, "init", "-q", "-b", "main");
		git(main, "commit", "-q", "--allow-empty", "-m", "first");
		git(main, "worktree", "add", "-q", "-b", "opened", opened);
		git(main, "worktree", "add", "-q", "-b", "unopened", unopened);
		await readFromGit(main);
		backend.folders[main] = B;
		let app = launch(
			savedWithTerminals(B, main, [main, opened, unopened], opened),
		);
		await app.header(B);
		await app.addShell();
		await app.type(B, opened, "typed");
		await app.rename(B, opened, "renamed");
		await app.type(B, unopened, "typed too");
		const { slotProcessIds, terminalLayoutId } = app.session(B, opened)!;
		expect(slotProcessIds).toHaveLength(2);

		const [newMain, newOpened, newUnopened] = pathsIn(join(dir, "moved"));
		renameSync(main, newMain);
		backend.folders = { [MAIN_A]: A, [newMain]: B };
		await readFromGit(newMain);
		expect(backend.worktrees[B].map(({ id }) => id)).toEqual([newMain]);
		await app.add(newMain);

		const waits = () => {
			expect(Object.keys(app.state(B)!.sessionsByWorktreeId)).toEqual([
				newMain,
			]);
			expect(app.saved(B, newOpened)).toMatchObject({
				note: "typed",
				title: "renamed",
				slotProcessIds,
				terminalLayoutId,
			});
			expect(app.saved(B, newUnopened)?.note).toBe("typed too");
			expect([...backend.running.keys()]).toEqual(app.panes(B, newMain));
			expect(app.panes(B, newMain)).toHaveLength(1);
		};
		waits();
		await app.refresh();
		waits();

		if (restarts) {
			const saved = savedNow(app);
			app.unmount();
			backend.running.clear();
			app = launch(saved);
			await app.header(B);
			waits();
		}

		git(newMain, "worktree", "repair", newOpened, newUnopened);
		await readFromGit(newMain);
		await app.refresh();
		await app.row(B, newOpened);
		await app.row(B, newUnopened);

		expect(new Set(app.entry(B).worktrees.map(({ id }) => id))).toEqual(
			new Set([newMain, newOpened, newUnopened]),
		);
		expect(app.session(B, newOpened)).toMatchObject({
			note: "typed",
			title: "renamed",
			slotProcessIds,
			terminalLayoutId,
		});
		expect(app.session(B, newUnopened)?.note).toBe("typed too");
		expect(backend.created.slice(-3)).toEqual([
			newOpened,
			newOpened,
			newUnopened,
		]);
		const shown = [newMain, newOpened, newUnopened].flatMap((id) =>
			app.panes(B, id),
		);
		expect(shown).toHaveLength(4);
		expect(shown.sort()).toEqual([...backend.running.keys()].sort());
	});
});

type Move = {
	root: string;
	addedAt: string;
	/** What git lists before and after the move, the worktree in question aside. */
	was: string[];
	is: string[];
	inner: string;
	newInner: string;
};
const moves: [string, Move][] = [
	[
		"its repository",
		{
			root: "/repos/B",
			addedAt: "/new/B",
			was: ["/repos/B"],
			is: ["/new/B"],
			inner: "/repos/B/trees/f",
			newInner: "/new/B/trees/f",
		},
	],
	[
		"the linked folder around it",
		{
			root: "/work/linked",
			addedAt: "/work/moved",
			was: ["/repos/B", "/work/linked"],
			is: ["/repos/B", "/work/moved"],
			inner: "/work/linked/trees/f",
			newInner: "/work/moved/trees/f",
		},
	],
];

describe.each(moves)("a worktree not listed since %s moved", (_, move) => {
	const { root, addedAt, was, is, inner, newInner } = move;
	const pane = `p:${inner}`;
	const list = (ids: string[]) =>
		ids.map((id, index) => worktree(id, index === 0));

	/** B is loaded, with `inner` selected. */
	const start = async (change?: (saved: PersistedSavedWorkspace) => void) => {
		backend.folders = { [root]: B };
		backend.worktrees = { [B]: list([...was, inner]) };
		const saved = savedWithTerminals(B, root, [...was, inner], inner);
		change?.(saved);
		const app = launch(saved);
		await app.hydrate(B);
		return app;
	};
	const moveFolder = () => {
		backend.folders = { [MAIN_A]: A, [addedAt]: B };
		backend.worktrees[B] = list(is);
	};
	const repair = async (app: App) => {
		backend.worktrees[B] = list([...is, newInner]);
		await app.refresh();
	};

	it.each<[string, (app: App) => Promise<unknown>]>([
		["on the screen", (app) => app.header(B)],
		[
			"open in the background",
			async (app) => {
				await app.header(B);
				await app.header(A);
			},
		],
		["not opened yet", async () => {}],
	])("waits when it is %s, the main one is shown", async (_, arrive) => {
		const app = await start();
		await arrive(app);
		moveFolder();

		await app.add(addedAt);

		expect(app.active()).toBe(B);
		expect(app.state(B)!.selectedWorktreeId).toBe(is[0]);
		expect(app.session(B, is[0])?.note).toBe(`saved ${was[0]}`);
		expect(app.entry(B).worktrees).toEqual(list(is));
		expect(app.session(B, newInner)).toBeUndefined();
		expect(app.saved(B, inner)).toBeUndefined();
		expect(app.saved(B, newInner)?.note).toBe(`saved ${inner}`);
		// Without waiting for a refresh.
		expect([...backend.running.keys()]).toEqual(app.panes(B, is[0]));
		expect(app.panes(B, is[0])).toHaveLength(1);

		await repair(app);
		await app.row(B, newInner);

		expect(app.session(B, newInner)?.note).toBe(`saved ${inner}`);
		expect(app.panes(B, newInner)).toEqual([`t${backend.created.length}`]);
		expect(app.hidden()).toEqual([]);
	});

	it("takes what is typed while its folder is being added", async () => {
		const app = await start();
		await app.header(B);
		moveFolder();
		backend.holds = ["list worktrees"];
		await app.add(addedAt);

		await app.type(B, inner, "typed late");
		await app.release();

		expect(app.saved(B, newInner)?.note).toBe("typed late");
	});

	it("goes along when the folder moves once more", async () => {
		const app = await start();
		await app.header(B);
		moveFolder();
		await app.add(addedAt);
		const again = (path: string) => path.replace(addedAt, "/third/B");
		backend.folders = { [MAIN_A]: A, "/third/B": B };
		backend.worktrees[B] = list(is.map(again));

		await app.add("/third/B");
		backend.worktrees[B] = list([...is.map(again), again(newInner)]);
		await app.refresh();

		expect(app.session(B, again(newInner))?.note).toBe(`saved ${inner}`);
		expect(app.saved(B, newInner)).toBeUndefined();
	});

	it("does not open with a terminal that is still being stopped", async () => {
		const app = await start();
		await app.header(B);
		moveFolder();

		await app.add(addedAt);

		expect(app.saved(B, newInner)?.processSessions).toMatchObject([
			{ id: pane, terminalSessionId: null },
		]);
	});

	it("leaves no terminal of a floating shell", async () => {
		const app = await start();
		await app.header(B);
		const shell = {
			...app.processes(B)[0],
			id: "floating",
			terminalSessionId: "t-floating",
		} satisfies ProcessSession;
		backend.running.set("t-floating", {
			id: "t-floating",
			workspaceId: B,
			worktreeId: inner,
		});
		await app.dispatch(B, {
			type: "session/registerFloatingShell",
			worktreeId: inner,
			process: shell,
		});
		moveFolder();

		await app.add(addedAt);

		expect([...backend.running.keys()]).toEqual(app.panes(B, is[0]));
	});

	it("leaves no terminal from before a reload of the window", async () => {
		const terminal = { id: "t-before", workspaceId: B, worktreeId: inner };
		const app = await start(({ snapshot }) => {
			const [process] = snapshot.worktreeSessions.at(-1)!.processSessions;
			process.terminalSessionId = terminal.id;
			backend.running.set(terminal.id, terminal);
		});
		moveFolder();

		await app.add(addedAt);
		expect([...backend.running.keys()]).toEqual(app.panes(B, is[0]));

		await repair(app);
		await app.row(B, newInner);
		expect(app.panes(B, newInner)).toEqual([`t${backend.created.length}`]);
	});

	it.each<[string, boolean, (app: App) => Promise<unknown>]>([
		["opened", false, (app) => app.header(B)],
		["restarted", true, (app) => app.restart(pane)],
		["given another shell", true, (app) => app.addShell()],
	])("leaves no terminal while it is %s", async (_, isOpen, begin) => {
		const app = await start();
		if (isOpen) await app.header(B);
		backend.holds = ["create terminal"];
		await begin(app);
		expect(backend.held).toHaveLength(1);
		backend.holds = [];
		moveFolder();
		await app.add(addedAt);
		await repair(app);
		await app.row(B, newInner);

		await app.release();

		expect(app.panes(B, newInner)).toHaveLength(1);
		expect(app.hidden()).toEqual([]);
		expect(backend.running.size).toBe(2);
	});

	it("comes back in any order of the add and a refresh", async () => {
		const runs = await everyOrder(async (choose) => {
			backend.reset();
			const app = await start();
			await app.header(B);
			await app.type(B, inner, "typed");
			backend.holds = ["open", "list worktrees", "stop terminal"];
			const steps = [
				[() => app.refresh()],
				[async () => moveFolder(), () => app.add(addedAt)],
			];
			for (;;) {
				const waiting = steps.filter((left) => left.length > 0);
				const count = waiting.length + backend.held.length;
				if (count === 0) break;
				const at = choose(count);
				if (at < waiting.length) await waiting[at].shift()!();
				else await app.release(at - waiting.length);
			}
			backend.holds = [];

			expect(app.saved(B, newInner)?.note).toBe("typed");
			expect([...backend.running.keys()]).toEqual(app.panes(B, is[0]));
			await repair(app);
			await app.row(B, newInner);
			expect(app.session(B, newInner)?.note).toBe("typed");
			expect(app.panes(B, newInner)).toHaveLength(1);
			expect(app.hidden()).toEqual([]);
			app.unmount();
		});
		expect(runs).toBeGreaterThan(10);
	});
});
