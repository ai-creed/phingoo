import { beforeEach, describe, expect, it } from "vitest";
import { renderApp } from "../helpers/app-hooks";
import { backend } from "../helpers/fake-desktop";
import {
	dormantWorkspace,
	loadedWorkspace,
	savedWorkspace,
	worktree,
} from "../helpers/saved-workspace";

const A = "workspace:A";
const B = "workspace:B";
const MAIN_A = "/repos/A";
const MAIN_B = "/repos/B";
const LINKED = "/repos/B/.worktrees/linked";

beforeEach(() => backend.reset());

const treesOfB = (...linked: string[]) => [
	worktree(MAIN_B, true),
	...linked.map((id) => worktree(id, false)),
];

/** An empty session of B is on the screen. */
async function start() {
	backend.folders = { [MAIN_B]: B };
	backend.worktrees = { [B]: treesOfB(LINKED) };
	const saved = savedWorkspace(B, MAIN_B, [LINKED], LINKED);
	saved.snapshot.commandPresets = [
		{ id: "preset", label: "tests", command: "pnpm test", target: "pinned" },
	];
	const app = renderApp([
		loadedWorkspace(A, [worktree(MAIN_A, true)]),
		dormantWorkspace(saved),
	]);
	await app.header(B);
	return app;
}
type App = Awaited<ReturnType<typeof start>>;

const starts: [string, (app: App) => unknown][] = [
	["an added shell", (app) => app.actions().handleAddAdHoc()],
	["a preset", (app) => app.actions().handleLaunchPreset("preset")],
	["a shell in a slot", (app) => app.actions().handleStartShellInSlot(0)],
];

describe.each(starts)("%s", (_name, launch) => {
	it.each<[string, (app: App) => Promise<unknown>]>([
		[
			"a refresh finds its worktree gone",
			(app) => {
				backend.worktrees = { [B]: treesOfB() };
				return app.refresh();
			},
		],
		["its worktree is removed", (app) => app.removeWorktree(LINKED)],
		["its workspace is removed", (app) => app.remove(B)],
	])("is stopped, and gets no command, when %s first", async (_what, goes) => {
		const app = await start();
		backend.holds = ["create terminal"];
		await app.does(() => launch(app));
		await goes(app);

		await app.release();

		expect(backend.created).toHaveLength(1);
		expect([...backend.running.keys()]).toEqual([]);
		expect(backend.sent).toEqual([]);
	});

	it("lands where it was started when the operator goes elsewhere first", async () => {
		const app = await start();
		backend.holds = ["create terminal"];
		await app.does(() => launch(app));
		await app.header(A);

		await app.release();

		expect(app.panes(B, LINKED)).toEqual(["t1"]);
		expect(app.panes(A, MAIN_A)).toEqual([]);
	});

	it("is stopped when another takes the last place first", async () => {
		const app = await start();
		for (let shells = 0; shells < 5; shells++) await app.addShell();

		await app.does(
			() => launch(app),
			() => launch(app),
		);

		expect(app.panes(B, LINKED)).toHaveLength(6);
		expect(backend.created).toHaveLength(7);
		expect(app.hidden()).toEqual([]);
	});
});

it.each<[string, (app: App) => unknown]>([
	["an added shell", (app) => app.actions().handleAddAdHoc()],
	["another shell", (app) => app.actions().handleStartShellInSlot(0)],
])(
	"a shell whose slot %s has taken gets the next one",
	async (_name, other) => {
		const app = await start();
		backend.holds = ["create terminal"];
		await app.does(
			() => app.actions().handleStartShellInSlot(0),
			() => other(app),
		);

		await app.release(1);
		await app.release();

		expect(app.panes(B, LINKED)).toEqual(["t2", "t1"]);
		expect(app.hidden()).toEqual([]);
	},
);

it.each([
	["its slot", 1],
	["the next slot", undefined],
])(
	"a process that comes into %s and keeps the selection is not selected",
	async (_name, slotIndex) => {
		const app = await start();
		await app.addShell();
		await app.dispatch(B, {
			type: "session/setTerminalLayout",
			worktreeId: LINKED,
			layoutId: "2-v",
		});
		const session = () => app.state(B)!.sessionsByWorktreeId[LINKED];
		const [selected] = session().slotProcessIds;

		await app.does(async () => {
			const process = await app.actions().spawnAdHocProcess();
			await app.actions().placeProcess(process!, slotIndex, true);
		});

		expect(app.panes(B, LINKED)).toEqual(["t1", "t2"]);
		expect(session().activeProcessSessionId).toBe(selected);
	},
);
