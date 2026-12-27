import { beforeEach, describe, expect, it } from "vitest";
import { renderApp } from "../helpers/app-hooks";
import { backend } from "../helpers/fake-desktop";
import { editor, useFakeEditor } from "../helpers/fake-editor";
import {
	dormantWorkspace,
	savedWithTerminals,
	savedWorkspace,
	worktree,
} from "../helpers/saved-workspace";

const [A, B, C] = ["workspace:A", "workspace:B", "workspace:C"];
const [MAIN_A, LINKED_A, NEW_A] = [
	"/repos/A",
	"/repos/A/.worktrees/f",
	"/repos/A/.worktrees/new",
];
const [MAIN_B, MAIN_C] = ["/repos/B", "/repos/C"];

beforeEach(() => {
	backend.reset();
	editor.reset();
	editor.workspaceId = A;
	backend.folders = { [MAIN_A]: A, [MAIN_B]: B, [MAIN_C]: C };
	backend.worktrees = {
		[A]: [worktree(MAIN_A, true), worktree(LINKED_A, false)],
		[B]: [worktree(MAIN_B, true)],
		[C]: [worktree(MAIN_C, true)],
	};
});

/** The linked session of A is on the screen, with a terminal in each of A. */
const start = async () => {
	const app = renderApp(
		[
			dormantWorkspace(
				savedWithTerminals(A, MAIN_A, [MAIN_A, LINKED_A], MAIN_A),
			),
			dormantWorkspace(savedWorkspace(B, MAIN_B, [MAIN_B], MAIN_B)),
		],
		{ useAlso: useFakeEditor },
	);
	await app.header(A);
	await app.row(A, LINKED_A);
	return { app, terminal: app.panes(A, MAIN_A)[0]! };
};
type App = Awaited<ReturnType<typeof start>>["app"];

const shown = (app: App) => app.state(app.active()!)?.selectedWorktreeId;

type Order = {
	order: (app: App) => Promise<void>;
	added: string;
	expectAdded: (app: App) => void;
};
const creation: Order = {
	order: (app) => app.createWorktree("new", "My title"),
	added: NEW_A,
	expectAdded: (app) => {
		expect(app.entry(A).worktrees.map(({ id }) => id)).toContain(NEW_A);
		expect(app.session(A, NEW_A)?.title).toBe("My title");
	},
};
const addition: Order = {
	order: (app) => app.add(MAIN_C),
	added: MAIN_C,
	expectAdded: (app) => {
		expect(app.session(C, MAIN_C)).toBeDefined();
		expect(app.entry(C).hydrationState).toBe(
			app.active() === C ? "active" : "inactiveLive",
		);
	},
};

const orders: [string, Order & { hold: (typeof backend.holds)[number] }][] = [
	["a session being created", { ...creation, hold: "create worktree" }],
	["a created session being listed", { ...creation, hold: "list worktrees" }],
	["a workspace being opened", { ...addition, hold: "open" }],
	["a workspace being listed", { ...addition, hold: "list worktrees" }],
];

describe.each(orders)("%s", (_, { order, hold, added, expectAdded }) => {
	const ordered = async () => {
		const started = await start();
		backend.holds = [hold];
		await order(started.app);
		backend.holds = [];
		return started;
	};

	it("does not replace the terminal that a jump went to meanwhile", async () => {
		const { app, terminal } = await ordered();
		await app.jumpToTerminal(terminal);

		await app.release();

		expectAdded(app);
		expect(app.active()).toBe(A);
		expect(shown(app)).toBe(MAIN_A);
		expect(app.failures).toEqual([]);
	});

	it.each([
		["of the workspace on the screen", A, MAIN_A],
		["of another workspace", B, MAIN_B],
	])("does not replace the main session %s", async (__, target, main) => {
		const { app } = await ordered();
		await app.jump(target);

		await app.release();

		expectAdded(app);
		expect(app.active()).toBe(target);
		expect(shown(app)).toBe(main);
	});

	it("does not end a jump that is still on its way", async () => {
		const { app } = await ordered();
		backend.holds = ["open"];
		await app.jump(B);

		await app.release();
		expectAdded(app);
		expect(app.active()).toBe(A);
		expect(shown(app)).toBe(LINKED_A);

		await app.release();
		expect(app.active()).toBe(B);
		expect(app.failures).toEqual([]);
	});

	it("leaves the question that a jump asks, and the edits", async () => {
		const { app } = await ordered();
		editor.hasEdits = true;
		await app.jump(B);

		await app.release();
		expectAdded(app);
		expect(shown(app)).toBe(LINKED_A);
		expect(editor).toMatchObject({ asked: 1, lost: 0 });

		await app.does(() => editor.answer("proceed"));
		expect(app.active()).toBe(B);
	});

	it("is shown when it was ordered after the jump", async () => {
		const { app, terminal } = await start();
		await app.jumpToTerminal(terminal);
		backend.holds = [hold];
		await order(app);

		await app.release();

		expectAdded(app);
		expect(shown(app)).toBe(added);
	});

	it("is shown when nothing else was asked for", async () => {
		const { app } = await ordered();

		await app.release();

		expectAdded(app);
		expect(shown(app)).toBe(added);
	});

	it("is shown after a jump that has failed", async () => {
		const { app } = await ordered();
		await app.jump("workspace:gone");
		expect(app.failures).toHaveLength(1);

		await app.release();

		expect(shown(app)).toBe(added);
	});

	it("is shown after a jump that the operator has canceled", async () => {
		const { app } = await ordered();
		editor.hasEdits = true;
		await app.jump(B);
		await app.does(() => editor.answer("cancel"));
		editor.hasEdits = false;

		await app.release();

		expect(shown(app)).toBe(added);
	});
});

it.each(["open", "list worktrees"] as const)(
	"a workspace that is being added (%s) does not replace what a jump that was loading by then has gone to",
	async (hold) => {
		const { app } = await start();
		backend.holds = ["open"];
		await app.jump(B);
		backend.holds = [hold];
		await addition.order(app);
		backend.holds = [];

		await app.release();
		expect(app.active()).toBe(B);
		await app.release();

		addition.expectAdded(app);
		expect(app.active()).toBe(B);
		expect(app.failures).toEqual([]);
	},
);
