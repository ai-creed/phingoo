import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../helpers/app-hooks";
import { everyOrder } from "../helpers/every-order";
import { backend, desktopClient } from "../helpers/fake-desktop";
import {
	dormantWorkspace,
	repo,
	savedWithTerminals,
	worktree,
} from "../helpers/saved-workspace";

const A = "workspace:A";
const B = "workspace:B";
const MAIN_A = "/repos/A";
const LINKED_A = "/repos/A/trees/f";
const MAIN = "/repos/B";
const LINKED = "/work/linked";
const OTHER = "/work/other";
const NEW_MAIN = "/new/B";
const LINK = "/links/B";

const list = (...ids: string[]) =>
	ids.map((id, index) => worktree(id, index === 0));

beforeEach(() => backend.reset());

/** A and B are loaded, B is on the screen with both of its sessions open. */
async function start(root = MAIN) {
	backend.folders = {
		[MAIN_A]: A,
		[MAIN]: B,
		[LINKED]: B,
		[OTHER]: B,
		[LINK]: B,
	};
	backend.worktrees = { [A]: list(MAIN_A, LINKED_A), [B]: list(MAIN, LINKED) };
	const app = renderApp([
		dormantWorkspace(savedWithTerminals(A, MAIN_A, [MAIN_A, LINKED_A], MAIN_A)),
		dormantWorkspace(savedWithTerminals(B, root, [MAIN, LINKED], MAIN)),
	]);
	await app.header(A);
	await app.header(B);
	await app.row(B, LINKED);
	return app;
}
type App = Awaited<ReturnType<typeof start>>;

const sessions = (app: App, workspaceId: string) =>
	Object.keys(app.state(workspaceId)!.sessionsByWorktreeId);
const appRoot = (app: App) => app.entry(B).repository.rootPath;

/** The operator renames the folder of the repository outside the app. */
function moveMain() {
	delete backend.folders[MAIN];
	backend.folders[NEW_MAIN] = B;
	backend.worktrees[B] = list(NEW_MAIN, LINKED);
}

/** A creation, a removal and a refresh, each of which must come to its end. */
async function worksIn(app: App, id: string, main: string, linked: string) {
	await app.header(id);
	const created = `${main}/.worktrees/new`;
	await app.createWorktree("new", "a title");
	expect(app.session(id, created)?.title).toBe("a title");

	await app.removeWorktree(linked);
	expect(sessions(app, id)).toEqual([main, created]);

	const outside = `${main}/outside`;
	backend.worktrees[id] = [...backend.worktrees[id], worktree(outside, false)];
	await app.refresh();
	expect(sessions(app, id)).toEqual([main, created, outside]);
	expect(app.hidden()).toEqual([]);
}

describe("an add whose opening is never answered", () => {
	it.each([
		["the same", B, MAIN, LINKED],
		["another", A, MAIN_A, LINKED_A],
	])("holds up nothing in %s workspace", async (_, id, main, linked) => {
		const app = await start();
		backend.holds = ["open"];
		await app.add(OTHER);
		backend.holds = [];

		await worksIn(app, id, main, linked);
		expect(backend.held.map(({ call }) => call)).toEqual(["open"]);
	});

	it("does not hold up another add of the same workspace", async () => {
		const app = await start();
		backend.holds = ["open"];
		await app.add(OTHER);
		backend.holds = [];
		await app.header(A);

		await app.add(MAIN);

		expect(app.active()).toBe(B);
	});
});

describe("an add of a moved folder that is opened, and whose listing", () => {
	const startAdd = async (call: "holds" | "fails") => {
		const app = await start();
		await app.type(B, LINKED, "typed");
		await app.type(B, MAIN, "typed too");
		moveMain();
		backend[call] = ["list worktrees"];
		await app.add(NEW_MAIN);
		backend[call] = [];
		return app;
	};
	const hasFollowed = (app: App, terminals: unknown[]) => {
		expect(appRoot(app)).toBe(NEW_MAIN);
		expect(sessions(app, B)).toEqual([NEW_MAIN, LINKED]);
		expect(app.session(B, NEW_MAIN)?.note).toBe("typed too");
		expect(app.session(B, LINKED)?.note).toBe("typed");
		expect(app.panes(B, NEW_MAIN)).toEqual(terminals);
		expect(app.hidden()).toEqual([]);
	};

	it.each([
		["is not answered", "holds"],
		["fails", "fails"],
	] as const)("%s, holds up nothing in another workspace", async (_, how) => {
		await worksIn(await startAdd(how), A, MAIN_A, LINKED_A);
	});

	it("comes late, lets a refresh of its workspace wait, and no session ends", async () => {
		const app = await startAdd("holds");
		const terminals = app.panes(B, MAIN);

		await app.refresh();
		expect(sessions(app, B)).toEqual([MAIN, LINKED]);

		await app.release();
		hasFollowed(app, terminals);
	});

	it("fails, leaves it to the next refresh to take the sessions along", async () => {
		const app = await startAdd("fails");
		const terminals = app.panes(B, MAIN);
		expect([appRoot(app), backend.roots[B]]).toEqual([NEW_MAIN, NEW_MAIN]);
		expect(sessions(app, B)).toEqual([MAIN, LINKED]);

		await app.refresh();

		hasFollowed(app, terminals);
	});
});

describe("an add of a linked folder that is opened, and whose listing fails", () => {
	const roots = (app: App) => [appRoot(app), backend.roots[B]];
	const startAdd = async () => {
		const app = await start();
		backend.fails = ["list worktrees"];
		await app.add(LINKED);
		backend.fails = [];
		return app;
	};

	it("gives the workspace its own root back at once", async () => {
		const app = await startAdd();
		expect(roots(app)).toEqual([MAIN, MAIN]);

		await app.removeWorktree(LINKED);
		await app.createWorktree("new");
		expect(sessions(app, B)).toEqual([MAIN, `${MAIN}/.worktrees/new`]);
	});

	it("makes it the root if the one before is gone", async () => {
		const app = await start();
		delete backend.folders[MAIN];
		backend.worktrees[B] = [worktree("/bare", true), worktree(LINKED, false)];
		backend.fails = ["list worktrees"];
		await app.add(LINKED);
		backend.fails = [];
		expect(roots(app)).toEqual([LINKED, LINKED]);

		await app.refresh();

		expect(roots(app)).toEqual([LINKED, LINKED]);
		expect(app.session(B, LINKED)?.note).toBe(`saved ${LINKED}`);
	});
});

it("a refresh ends although another session has the path that the main folder moved to", async () => {
	backend.folders = { [LINK]: B, [MAIN]: B };
	backend.worktrees = { [B]: list(MAIN) };
	const app = renderApp([
		dormantWorkspace(savedWithTerminals(B, LINK, [MAIN, NEW_MAIN], MAIN)),
	]);
	await app.header(B);
	moveMain();
	const opened = vi.spyOn(desktopClient.workspace, "openRepository");
	// Otherwise it would go on for ever.
	opened.mockImplementation(async (path) => {
		if (opened.mock.calls.length > 5) throw new Error("opened too often");
		return { workspaceId: B, repository: repo(path) };
	});

	await app.refresh();

	expect(app.failures).toEqual([]);
	expect(opened).toHaveBeenCalledTimes(1);
	expect(app.session(B, NEW_MAIN)?.note).toBe(`saved ${NEW_MAIN}`);
	vi.restoreAllMocks();
});

it("a refresh opens nothing as long as its workspace is where it was", async () => {
	const app = await start();
	backend.worktrees[B] = [...backend.worktrees[B], worktree(OTHER, false)];
	backend.holds = ["open"];

	await app.refresh();
	await app.refresh();

	expect(backend.held).toEqual([]);
	expect(sessions(app, B)).toEqual([MAIN, LINKED, OTHER]);
});

it.each([["open"], ["list worktrees"]] as const)(
	"both sides stay in one folder when the root is to be kept and '%s' fails then",
	async (call) => {
		const app = await start();
		await app.header(A);
		backend.holds = ["list worktrees"];
		await app.add(LINKED);
		backend.holds = [];
		const [{ go }] = backend.held.splice(0, 1);
		await app.does(() => {
			go();
			// Once that listing is answered.
			queueMicrotask(() => (backend.fails = [call]));
		});

		expect(app.active()).toBe(B);
		expect(appRoot(app)).toBe(backend.roots[B]);
	},
);

describe("in any order", () => {
	type Step = (app: App) => Promise<void>;

	/** `check` tells what is wrong, for the message with the order. */
	const inEveryOrder = async (
		begin: () => Promise<App>,
		[first, second]: [Step, Step],
		check: (app: App) => Promise<void>,
	) => {
		const runs = await everyOrder(async (choose) => {
			backend.reset();
			const app = await begin();
			backend.holds = ["open", "list worktrees"];
			const steps = [first, second];
			const order: string[] = [];
			while (steps.length + backend.held.length > 0) {
				const at = choose(steps.length + backend.held.length);
				if (at < steps.length) {
					const [step] = steps.splice(at, 1);
					order.push(step === first ? "first" : "second");
					await step(app);
				} else {
					order.push(backend.held[at - steps.length].call);
					await app.release(at - steps.length);
				}
			}
			backend.holds = [];
			try {
				await check(app);
			} catch (error) {
				throw new Error(order.join(", "), { cause: error });
			}
			app.unmount();
		});
		expect(runs).toBeGreaterThan(10);
	};
	const add =
		(path: string): Step =>
		(app) =>
			app.add(path);

	it("the main folder becomes the root when a linked one is added along with it", async () => {
		const begin = async () => {
			const app = await start(LINKED);
			backend.worktrees[B] = list(MAIN, LINKED, OTHER);
			await app.refresh();
			await app.header(A);
			return app;
		};
		await inEveryOrder(begin, [add(OTHER), add(MAIN)], async (app) => {
			expect([appRoot(app), backend.roots[B]]).toEqual([MAIN, MAIN]);
			expect(app.active()).toBe(B);
			expect(app.session(B, LINKED)?.note).toBe(`saved ${LINKED}`);
			expect(app.hidden()).toEqual([]);
		});
	});

	it("the root is kept when a refresh finishes an add and another comes", async () => {
		const begin = async () => {
			const app = await start();
			backend.worktrees[B] = list(MAIN, LINKED, OTHER);
			backend.fails = ["list worktrees"];
			await app.add(LINKED);
			backend.fails = [];
			return app;
		};
		const refresh: Step = (app) => app.refresh();
		await inEveryOrder(begin, [refresh, add(OTHER)], async (app) => {
			expect([appRoot(app), backend.roots[B]]).toEqual([MAIN, MAIN]);
			expect(app.session(B, LINKED)?.note).toBe(`saved ${LINKED}`);
			expect(app.hidden()).toEqual([]);
		});
	});

	it("every session goes along when two folders of a repository that has moved are added", async () => {
		const begin = async () => {
			const app = await start();
			moveMain();
			return app;
		};
		await inEveryOrder(begin, [add(LINKED), add(NEW_MAIN)], async (app) => {
			await app.refresh();
			expect([appRoot(app), backend.roots[B]]).toEqual([NEW_MAIN, NEW_MAIN]);
			expect(app.session(B, NEW_MAIN)?.note).toBe(`saved ${MAIN}`);
			expect(app.panes(B, NEW_MAIN)).toHaveLength(1);
			expect(app.hidden()).toEqual([]);
		});
	});

	it.each<[string, Step, string]>([
		["another refresh", (app) => app.refresh(), LINK],
		["an add of the link", add(LINK), LINK],
		["an add of the new folder", add(NEW_MAIN), NEW_MAIN],
	])(
		"every session goes along when a refresh finds its link at a new folder, with %s",
		async (_, other, root) => {
			const begin = async () => {
				const app = await start(LINK);
				moveMain();
				return app;
			};
			const refresh: Step = (app) => app.refresh();
			await inEveryOrder(begin, [refresh, other], async (app) => {
				expect(app.failures).toEqual([]);
				expect([appRoot(app), backend.roots[B]]).toEqual([root, root]);
				expect(sessions(app, B)).toEqual([NEW_MAIN, LINKED]);
				expect(app.session(B, NEW_MAIN)?.note).toBe(`saved ${MAIN}`);
				expect(app.panes(B, NEW_MAIN)).toHaveLength(1);
				expect(app.hidden()).toEqual([]);
			});
		},
	);

	it("both sides end in one folder when a load in the background and an add meet", async () => {
		const begin = async () => {
			backend.folders = { [MAIN_A]: A, [MAIN]: B, [LINKED]: B };
			backend.worktrees = { [A]: list(MAIN_A), [B]: list(MAIN, LINKED) };
			const app = renderApp([
				dormantWorkspace(savedWithTerminals(A, MAIN_A, [MAIN_A], MAIN_A)),
				dormantWorkspace(savedWithTerminals(B, LINKED, [MAIN, LINKED], LINKED)),
			]);
			await app.header(A);
			return app;
		};
		const load: Step = (app) => app.hydrate(B);
		await inEveryOrder(begin, [load, add(MAIN)], async (app) => {
			await app.refresh();
			expect(appRoot(app)).toBe(backend.roots[B]);
			expect(app.active()).toBe(B);
			expect(app.session(B, LINKED)?.note).toBe(`saved ${LINKED}`);
			expect(app.panes(B, LINKED)).toHaveLength(1);
			expect(app.hidden()).toEqual([]);
		});
	});
});
