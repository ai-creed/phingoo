import { beforeEach, describe, expect, it } from "vitest";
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
const MAIN_B = "/repos/B";
const LINKED = "/repos/B/.worktrees/linked";
const PANE = `p:${LINKED}`;

beforeEach(() => backend.reset());

const treesOfB = (...linked: string[]) => [
	worktree(MAIN_B, true),
	...linked.map((id) => worktree(id, false)),
];

/** The saved pane opens as soon as B is shown. */
function start({ live = false, failing = 0 } = {}) {
	backend.reset();
	backend.folders = { [MAIN_A]: A, [MAIN_B]: B };
	backend.worktrees = { [B]: treesOfB(LINKED) };
	backend.failingTerminal = failing;
	const saved = savedWithTerminals(B, MAIN_B, [LINKED], LINKED);
	const [process] = saved.snapshot.worktreeSessions[0].processSessions;
	process.command = "claude";
	if (live) {
		process.terminalSessionId = "old";
		const running = { id: "old", workspaceId: B, worktreeId: LINKED };
		backend.running.set(running.id, running);
	}
	return renderApp([
		loadedWorkspace(A, [worktree(MAIN_A, true)]),
		dormantWorkspace(saved),
	]);
}
type App = ReturnType<typeof start>;

const steps = {
	restart: (app: App) => app.restart(PANE),
	close: (app: App) => app.close(PANE),
	"worktree goes": (app: App) => {
		backend.worktrees = { [B]: treesOfB() };
		return app.refresh();
	},
	// The list that the dialog waits for only delays the press of its button, and
	// this step comes at every moment anyway. The removal's own list is held.
	"worktree removed": async (app: App) => {
		const { holds } = backend;
		backend.holds = holds.filter((call) => call !== "list terminals");
		await app.askToRemoveWorktree(LINKED);
		backend.holds = holds;
		await app.confirmRemoval();
	},
	"workspace removed": (app: App) => app.remove(B),
	"workspace added again": (app: App) => app.add(MAIN_B),
};
type Step = keyof typeof steps;

/**
 * What is wrong once nothing is under way any more. `isBack` tells whether the
 * workspace was added after its removal had taken place.
 */
function faults(app: App, done: Step[], isBack: boolean): string[] {
	const found = app.hidden().map((id) => `${id} runs without a pane`);
	if (
		(done.includes("worktree removed") || done.includes("worktree goes")) &&
		(app.session(B, LINKED) ||
			backend.worktrees[B].some(({ id }) => id === LINKED))
	) {
		found.push("the worktree is still there");
	}
	if (done.includes("workspace removed") && !isBack && app.entry(B)) {
		found.push("the workspace is still there");
	}
	const panes = app.processes(B);
	const isPaneKept = done.every((step) => step === "restart") || isBack;
	if (panes.length !== (isPaneKept ? 1 : 0)) {
		found.push(`${panes.length} panes`);
	}
	for (const { status, terminalSessionId } of panes) {
		const isRunning = backend.running.has(terminalSessionId ?? "");
		const isMarkedRunning = status === "running";
		if (isRunning !== isMarkedRunning) {
			found.push(
				`${status}, and its terminal ${isRunning ? "runs" : "is gone"}`,
			);
		}
		if (!isRunning && !backend.failingTerminal) found.push("no terminal");
	}
	const receivers = backend.sent.map((line) => line.split(":")[0]);
	if (new Set(receivers).size < receivers.length) found.push("sent twice");
	return found;
}

const manyOrders = { timeout: 30_000 };

describe("a pane belongs to whoever asked for it last", manyOrders, () => {
	it.each<[Step[], Parameters<typeof start>[0]]>([
		[["restart"], {}],
		[["restart", "restart"], {}],
		[["restart"], { failing: 1 }],
		[["restart"], { failing: 2 }],
		[["restart"], { live: true }],
		[["close"], {}],
		[["close"], { live: true }],
		[["restart", "close"], {}],
		[["restart", "close"], { live: true }],
		[["worktree goes"], {}],
		[["worktree removed"], {}],
		[["workspace removed"], {}],
		[["restart", "worktree goes"], {}],
		[["restart", "worktree removed"], {}],
		[["restart", "workspace removed"], {}],
		[["worktree goes", "restart"], {}],
		[["worktree removed", "restart"], {}],
		[["workspace removed", "restart"], {}],
		[["workspace removed", "workspace added again"], {}],
	])("opening, then %j, with %o, in every order", async (todo, options) => {
		const wrong: string[] = [];
		await everyOrder(async (choose) => {
			const app = start(options);
			backend.holds = [
				"list terminals",
				"create terminal",
				"stop terminal",
				"rebind",
				"remove worktree",
			];
			await app.header(B);
			const left = [...todo];
			const order: string[] = [];
			let isBack = false;
			while (backend.held.length + left.length > 0) {
				const { held } = backend;
				const choice = choose(held.length + Math.min(left.length, 1));
				if (choice < held.length) {
					order.push(`(${held[choice].call})`);
					await app.release(choice);
				} else {
					const step = left.shift()!;
					order.push(step);
					// While the removal still waits for the list, an add only shows the
					// workspace, and the removal is yet to come.
					isBack = step === "workspace added again" && !app.entry(B);
					await steps[step](app);
				}
			}
			const found = faults(app, todo, isBack);
			if (found.length > 0) wrong.push(`${order.join(", ")}: ${found}`);
			app.unmount();
		});
		expect(wrong).toEqual([]);
	});
});

it("the terminal that a restart has overtaken is stopped", async () => {
	const app = start();
	backend.holds = ["create terminal"];
	await app.header(B);
	await app.restart(PANE);

	await app.release(1);
	expect(app.panes(B, LINKED)).toEqual(["t2"]);
	await app.release();

	expect(app.panes(B, LINKED)).toEqual(["t2"]);
	expect([...backend.running.keys()]).toEqual(["t2"]);
	expect(backend.sent).toEqual(["t2: claude"]);
});

it("a terminal that was created for a removed workspace is stopped when that is back", async () => {
	const app = start();
	backend.holds = ["create terminal"];
	await app.header(B);
	await app.remove(B);
	await app.add(MAIN_B);

	await app.release();
	await app.release();

	expect(app.panes(B, LINKED)).toEqual(["t2"]);
	expect([...backend.running.keys()]).toEqual(["t2"]);
});

it("a restart that fails on a pane without a terminal ends as an error", async () => {
	const app = start({ failing: 2 });
	backend.holds = ["create terminal"];
	await app.header(B);
	await app.restart(PANE);

	await app.release(1);
	await app.release();

	expect(app.processes(B)).toMatchObject([
		{ status: "error", terminalSessionId: null },
	]);
	expect(app.hidden()).toEqual([]);
});
