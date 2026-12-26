import { act, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useActiveWorkspace } from "../../../src/app/hooks/use-active-workspace";
import { usePendingRestores } from "../../../src/app/hooks/use-pending-restores";
import { useWorkspaceLifecycle } from "../../../src/app/hooks/use-workspace-lifecycle";
import { useWorkspaceRemoval } from "../../../src/app/hooks/use-workspace-removal";
import { useWorktreeInventory } from "../../../src/app/hooks/use-worktree-inventory";
import { useWorktreeSelection } from "../../../src/app/hooks/use-worktree-selection";
import { registerInlineEditor } from "../../../src/features/viewer/inline-editor-registry";
import type { PersistedSavedWorkspace } from "../../../shared/models/persisted-workspace-state";
import type { TerminalSession } from "../../../shared/models/terminal-session";
import type { Worktree } from "../../../shared/models/worktree";
import {
	dormantWorkspace,
	loadedWorkspace,
	nextSavedNote,
	savedWithTerminals,
	worktree,
} from "../helpers/saved-workspace";
import { lifecycleOptions } from "../helpers/workspace-lifecycle-options";

const backend = vi.hoisted(() => ({
	/** What git lists for B. */
	worktrees: [] as Worktree[],
	/** Where terminals were started, in that order: the first is t1. */
	created: [] as string[],
	running: new Set<string>(),
	sent: [] as string[],
	/** While set, what is asked of terminals waits for `proceed`. */
	holds: false,
	held: [] as (() => void)[],
}));

vi.mock("../../../src/lib/desktop-client", () => ({
	workspace: {
		openRepository: async (rootPath: string) => ({
			workspaceId: "workspace:repoB",
			repository: { id: "b", name: "repoB", rootPath, repoId: null },
		}),
	},
	repository: { listWorktrees: async () => backend.worktrees },
	terminals: {
		list: async () => {
			const live = [...backend.running].map((id) => ({
				id,
				status: "running",
				exitCode: null,
			}));
			await answered();
			return live;
		},
	},
	agentPtys: { remove: async () => {} },
	diagnostics: { logShellEvent: async () => {} },
}));

const answered = () =>
	backend.holds &&
	new Promise<void>((resolve) => {
		backend.held.push(resolve);
	});

const A = "workspace:repoA";
const B = "workspace:repoB";
const MAIN_B = "/repos/repoB";
const FEATURE_B = "/repos/repoB/.worktrees/feature";
const ONLY_MAIN = [worktree(MAIN_B, true)];
const BOTH = [...ONLY_MAIN, worktree(FEATURE_B, false)];

/** Each saved session has a note and runs an agent in one pane. */
function savedB(): PersistedSavedWorkspace {
	const saved = savedWithTerminals(B, MAIN_B, [MAIN_B, FEATURE_B], FEATURE_B);
	for (const session of saved.snapshot.worktreeSessions) {
		session.processSessions[0].command = "claude";
	}
	return saved;
}

beforeEach(() => {
	backend.worktrees = BOTH;
	backend.created.length = 0;
	backend.running.clear();
	backend.sent.length = 0;
	backend.holds = false;
	backend.held.length = 0;
});

/** Lets everything run that waits for nothing but promises. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

type App = ReturnType<typeof setup>;

/** A is loaded and on the screen, B is listed as it was saved. */
function setup({ saved = savedB(), strict = false, isStarted = true } = {}) {
	const stopSession = async (id: string) => void backend.running.delete(id);
	const createSession = async (
		workspaceId: string,
		worktreeId: string,
		cwd: string,
	): Promise<TerminalSession> => {
		const id = `t${backend.created.push(cwd)}`;
		await answered();
		backend.running.add(id);
		const session = { id, workspaceId, worktreeId, cwd };
		return { ...session, status: "running", exitCode: null };
	};
	const { result, unmount } = renderHook(
		() => {
			const workspaces = useActiveWorkspace();
			const restores = usePendingRestores();
			const terminals = { stopSession, removeSession: () => {} };
			const lifecycle = useWorkspaceLifecycle(
				lifecycleOptions({
					...workspaces,
					...restores,
					...terminals,
					createSession,
					sendInput: async (id, data) =>
						void backend.sent.push(`${id}: ${data.trim()}`),
				}),
			);
			const selection = useWorktreeSelection({ ...workspaces, ...lifecycle });
			const refresh = useWorktreeInventory({ ...workspaces, ...terminals });
			const removal = useWorkspaceRemoval({ ...workspaces, ...terminals });
			return { workspaces, restores, lifecycle, selection, refresh, removal };
		},
		{ wrapper: strict ? StrictMode : undefined },
	);
	const now = () => result.current;
	const stateB = () => now().workspaces.getWorkspaceStateById(B)!;
	const dispatchToB: ReturnType<
		ReturnType<typeof useActiveWorkspace>["createScopedWorkspaceDispatch"]
	> = (action) => now().workspaces.createScopedWorkspaceDispatch(B)(action);
	/** Rendered right after the event, like a click, and then as it goes on. */
	const does = async (...events: (() => unknown)[]) => {
		act(() => {
			for (const event of events) void event();
		});
		await act(settle);
	};
	if (isStarted) {
		act(() => {
			for (const workspace of [
				loadedWorkspace(A, [worktree("/repos/repoA", true)]),
				dormantWorkspace(saved),
			]) {
				now().workspaces.dispatchAppWorkspaces({
					type: "workspace/register",
					workspace,
				});
			}
		});
	}

	const events = {
		header: (workspaceId = B) => now().lifecycle.activateWorkspace(workspaceId),
		row: (worktreeId: string) =>
			now().selection.handleSelectSidebarWorktree(B, worktreeId),
		jump: () => now().selection.handleSelectMainWorktree(B),
	};
	return {
		does,
		events,
		unmount,
		hydrate: () => does(() => now().lifecycle.hydrateWorkspace(B)),
		header: (workspaceId = B) => does(() => events.header(workspaceId)),
		row: (worktreeId: string) => does(() => events.row(worktreeId)),
		jump: () => does(events.jump),
		add: () => does(() => now().lifecycle.handleLoadPath(MAIN_B)),
		/** As App does it for the voice assistant. */
		focusByVoice: (worktreeId: string) =>
			does(() => {
				now().workspaces.dispatchAppWorkspaces({
					type: "workspace/select",
					workspaceId: B,
				});
				dispatchToB({ type: "session/selectWorktree", worktreeId });
			}),
		remove: (workspaceId: string) =>
			does(() => now().removal.handleRemoveWorkspace(workspaceId)),
		/** The worktrees change on the disk; a new one can be selected. */
		relist: (worktrees: Worktree[], preferredSelectedWorktreeId?: string) => {
			backend.worktrees = worktrees;
			return does(() => now().refresh({ preferredSelectedWorktreeId }));
		},
		start: () =>
			does(() => now().lifecycle.restoreWorkspace(saved.snapshot, "prompt")),
		type: (worktreeId: string, note: string) =>
			does(() => dispatchToB({ type: "session/setNote", worktreeId, note })),
		report: (source: "mcp" | "workflow", worktreeId = FEATURE_B) =>
			does(() =>
				dispatchToB({
					type: "session/reportAgentAttention",
					worktreeId,
					reason: {
						source,
						state: "failed",
						summary: `${source} stopped`,
						nextAction: null,
						reportedAt: 1_000,
					},
				}),
			),
		reports: (worktreeId = FEATURE_B) =>
			Object.keys(
				stateB().sessionsByWorktreeId[worktreeId].agentAttentionReasons,
			),
		/** As the cross of a pane does it. */
		closePane: (worktreeId: string, processId = `p:${worktreeId}`) =>
			does(() => {
				const { terminalSessionId } = stateB().processSessionsById[processId];
				if (terminalSessionId) void stopSession(terminalSessionId);
				dispatchToB({ type: "session/closeProcess", worktreeId, processId });
			}),
		/** Lets the terminals go on until none is held. */
		proceed: async () => {
			while (backend.held.length > 0) {
				await does(...backend.held.splice(0));
			}
		},
		restart: (processId: string, terminalSessionId: string) =>
			does(() => {
				backend.running.add(terminalSessionId);
				dispatchToB({
					type: "session/replaceProcessTerminal",
					processId,
					terminalSessionId,
				});
			}),
		shown: () =>
			now().workspaces.appWorkspaces.activeWorkspaceId === B
				? now().workspaces.workspaceState.selectedWorktreeId
				: null,
		note: (worktreeId: string) =>
			stateB().sessionsByWorktreeId[worktreeId]?.note,
		savedNote: (worktreeId: string) =>
			nextSavedNote(
				now().workspaces.appWorkspaces.workspacesById[B],
				now().restores.pendingRestoreSessions,
				worktreeId,
			),
		/** The terminal in each of its panes. */
		panes: (worktreeId: string) =>
			stateB().sessionsByWorktreeId[worktreeId].processSessionIds.map(
				(id) => stateB().processSessionsById[id].terminalSessionId,
			),
		/** Terminals that run and that no pane shows. */
		hidden: () => {
			const shown = Object.values(stateB().processSessionsById).map(
				(process) => process.terminalSessionId,
			);
			return [...backend.running].filter((id) => !shown.includes(id));
		},
	};
}

describe("a session that comes on the screen", () => {
	const inBackground =
		(arrive: (app: App) => Promise<void>) => async (app: App) => {
			await app.hydrate();
			expect(backend.created).toEqual([]);
			await arrive(app);
		};
	const ways: [string, string[], (app: App) => Promise<void>][] = [
		[
			"a click on the header, or a shortcut",
			[FEATURE_B],
			inBackground((app) => app.header()),
		],
		[
			"a click on the row that is selected there",
			[FEATURE_B],
			inBackground((app) => app.row(FEATURE_B)),
		],
		[
			"a click on another row",
			[MAIN_B],
			inBackground((app) => app.row(MAIN_B)),
		],
		["a jump", [MAIN_B], inBackground((app) => app.jump())],
		["an add of its path", [FEATURE_B], inBackground((app) => app.add())],
		["the voice", [MAIN_B], inBackground((app) => app.focusByVoice(MAIN_B))],
		[
			"the removal of the workspace that was there",
			[FEATURE_B],
			inBackground((app) => app.remove(A)),
		],
		[
			"the end of the worktree that was there",
			[FEATURE_B, MAIN_B],
			inBackground(async (app) => {
				await app.header();
				await app.relist(ONLY_MAIN);
			}),
		],
		[
			"the return of its worktree",
			[MAIN_B, FEATURE_B],
			async (app) => {
				backend.worktrees = ONLY_MAIN;
				await app.hydrate();
				await app.header();
				await app.relist(BOTH, FEATURE_B);
			},
		],
		["a load", [FEATURE_B], (app) => app.header()],
	];

	describe.each([
		["", false],
		[", with the double effects of development", true],
	])("once%s", (_name, strict) => {
		it.each(ways)(
			"is opened as it was saved by %s",
			async (_way, opened, arrive) => {
				const app = setup({ strict });

				await arrive(app);

				const shown = opened.at(-1)!;
				expect(app.shown()).toBe(shown);
				expect(app.note(shown)).toBe(`saved ${shown}`);
				expect(app.savedNote(shown)).toBe(`saved ${shown}`);
				expect(app.panes(shown)).toEqual([`t${opened.length}`]);
				expect(backend.created).toEqual(opened);
				expect(app.hidden()).toEqual([]);
			},
		);

		it.each([
			["it is there", BOTH, FEATURE_B],
			["it is gone and another is shown", ONLY_MAIN, MAIN_B],
		])(
			"is opened as it was saved by the start, when %s",
			async (_when, worktrees, shown) => {
				backend.worktrees = worktrees;
				const app = setup({ strict, isStarted: false });

				await app.start();

				expect(app.shown()).toBe(shown);
				expect(app.note(shown)).toBe(`saved ${shown}`);
				expect(app.panes(shown)).toEqual(["t1"]);
				expect(backend.created).toEqual([shown]);
				for (const id of [MAIN_B, FEATURE_B]) {
					expect(app.savedNote(id)).toBe(`saved ${id}`);
				}
			},
		);
	});

	it("keeps what is typed into it after a click on the header", async () => {
		const app = setup();
		await app.hydrate();
		await app.header();

		await app.type(FEATURE_B, "typed");
		expect(app.savedNote(FEATURE_B)).toBe("typed");

		await app.header(A);
		await app.row(MAIN_B);
		await app.row(FEATURE_B);
		await app.add();
		expect(app.note(FEATURE_B)).toBe("typed");
		expect(app.savedNote(FEATURE_B)).toBe("typed");
		expect(backend.created).toEqual([FEATURE_B, MAIN_B]);
	});

	it("is the only one that opens, once, however the operator switches", async () => {
		const moves = ["to B", "to A", MAIN_B, FEATURE_B];
		const sequences = moves.flatMap((a) =>
			moves.flatMap((b) =>
				moves.flatMap((c) => moves.map((d) => [a, b, c, d])),
			),
		);
		const wrong: string[] = [];
		for (const sequence of sequences) {
			for (const unrendered of [-1, 0, 1, 2]) {
				backend.created.length = 0;
				backend.running.clear();
				const app = setup();
				await app.hydrate();
				const event = (move: string) => () =>
					move === "to B"
						? app.events.header()
						: move === "to A"
							? app.events.header(A)
							: app.events.row(move);

				let selected = FEATURE_B;
				const shown = new Set<string>();
				const passedBy = new Set<string>();
				for (let index = 0; index < sequence.length; index++) {
					const move = sequence[index];
					if (move.startsWith("/")) selected = move;
					// A click opens its row at once, the rest follows the render.
					if (move === "to B" && index === unrendered) passedBy.add(selected);
					else if (move !== "to A") shown.add(selected);
					if (index === unrendered) {
						await app.does(event(move), event(sequence[index + 1]));
					} else if (index !== unrendered + 1 || unrendered < 0) {
						await app.does(event(move));
					}
				}

				const { created } = backend;
				const isRight =
					new Set(created).size === created.length &&
					[...shown].every((id) => created.includes(id)) &&
					created.every((id) => shown.has(id) || passedBy.has(id)) &&
					created.every((id) => app.panes(id).every(Boolean)) &&
					app.hidden().length === 0;
				if (!isRight) {
					wrong.push(`${sequence.join(", ")} (${unrendered}): ${created}`);
				}
				app.unmount();
			}
		}
		expect(wrong.length, wrong.slice(0, 4).join("\n")).toBe(0);
	}, 20_000);
});

describe("a pane that is closed", () => {
	const again: [string, (app: App, worktreeId: string) => Promise<void>][] = [
		["a click on its row", (app, worktreeId) => app.row(worktreeId)],
		["an add of its path", (app) => app.add()],
	];

	it.each(again)(
		"stays closed after a click on the header and %s",
		async (_name, comeAgain) => {
			const app = setup();
			await app.hydrate();
			await app.header();

			await app.closePane(FEATURE_B);
			await comeAgain(app, FEATURE_B);

			expect(app.panes(FEATURE_B)).toEqual([]);
			expect([...backend.running]).toEqual([]);
			expect(backend.created).toEqual([FEATURE_B]);
		},
	);

	it.each(again)(
		"stays closed after a start without the selected worktree and %s",
		async (_name, comeAgain) => {
			backend.worktrees = ONLY_MAIN;
			const app = setup({ isStarted: false });
			await app.start();

			await app.closePane(MAIN_B);
			await comeAgain(app, MAIN_B);

			expect(app.panes(MAIN_B)).toEqual([]);
			expect([...backend.running]).toEqual([]);
			expect(backend.created).toEqual([MAIN_B]);
		},
	);

	/** The selected session has two panes, p1 and p2. */
	function savedWithTwoPanes() {
		const saved = savedB();
		const session = saved.snapshot.worktreeSessions[1];
		const [process] = session.processSessions;
		session.processSessions = ["p1", "p2"].map((id) => ({ ...process, id }));
		session.slotProcessIds = ["p1", "p2"];
		session.terminalLayoutId = "2-v";
		return saved;
	}

	it.each([
		["p1", ["t2"], ["t2: claude"]],
		["p2", ["t1"], ["t1: claude"]],
	])(
		"while the first terminal opens leaves nothing behind (%s)",
		async (closed, panes, sent) => {
			const app = setup({ saved: savedWithTwoPanes() });
			await app.hydrate();
			backend.holds = true;
			await app.header();
			// The list of live terminals; then the first terminal is being created.
			await app.does(...backend.held.splice(0));
			expect(backend.created).toEqual([FEATURE_B]);

			await app.closePane(FEATURE_B, closed);
			await app.proceed();
			backend.holds = false;
			await app.row(FEATURE_B);

			expect(app.panes(FEATURE_B)).toEqual(panes);
			expect(app.hidden()).toEqual([]);
			expect(backend.sent).toEqual(sent);
		},
	);

	it("takes along a terminal that still runs from before a reload", async () => {
		const saved = savedB();
		const [process] = saved.snapshot.worktreeSessions[1].processSessions;
		process.terminalSessionId = "from before";
		backend.running.add("from before");
		const app = setup({ saved });
		await app.hydrate();
		backend.holds = true;
		await app.header();

		await app.closePane(FEATURE_B);
		await app.proceed();

		expect(app.panes(FEATURE_B)).toEqual([]);
		expect([...backend.running]).toEqual([]);
		expect(backend.created).toEqual([]);
	});
});

it("a pane that is restarted while its terminal opens keeps the operator's", async () => {
	const app = setup();
	await app.hydrate();
	backend.holds = true;
	await app.header();
	await app.does(...backend.held.splice(0));

	await app.restart(`p:${FEATURE_B}`, "restarted");
	await app.proceed();
	backend.holds = false;
	await app.row(FEATURE_B);

	expect(app.panes(FEATURE_B)).toEqual(["restarted"]);
	expect([...backend.running]).toEqual(["restarted"]);
	expect(backend.sent).toEqual([]);
});

it.each<[string, (app: App) => Promise<void>]>([
	["a click on its row", (app) => app.row(FEATURE_B)],
	["an add of its path", (app) => app.add()],
])(
	"nothing hidden starts for a worktree that went and returned, after %s",
	async (_name, comeAgain) => {
		const app = setup();
		await app.hydrate();
		await app.header();
		await app.relist(ONLY_MAIN);
		await app.relist(BOTH, FEATURE_B);

		await comeAgain(app);

		// It was open, so its session went with it.
		expect(app.panes(FEATURE_B)).toEqual([]);
		expect(app.savedNote(FEATURE_B)).toBe(app.note(FEATURE_B));
		expect(app.savedNote(MAIN_B)).toBe(`saved ${MAIN_B}`);
		expect(backend.created).toEqual([FEATURE_B, MAIN_B]);
		expect(app.hidden()).toEqual([]);
	},
);

describe("while a file of A is open in an editor", () => {
	/** Each question to the editor, until it is answered. */
	const questions: ((answer: "proceed" | "cancel") => void)[] = [];
	let asked: number;
	let hasEdits: boolean;
	let close: () => void;

	beforeEach(() => {
		questions.length = asked = 0;
		hasEdits = false;
		close = registerInlineEditor(
			{ workspaceId: A, worktreeId: "/repos/repoA", relativePath: "a.ts" },
			{
				isDirty: () => hasEdits,
				requestSwitch: () => {
					asked++;
					return new Promise((resolve) => questions.push(resolve));
				},
			},
		);
	});
	afterEach(() => close());

	/** Each answer is rendered before the next question. */
	const answer = async (app: App, ...answers: ("proceed" | "cancel")[]) => {
		for (const each of answers) {
			await app.does(() => {
				if (each === "proceed") hasEdits = false;
				questions.shift()?.(each);
			});
		}
	};
	const ways: ["a click on a row" | "a jump", (app: App) => Promise<void>][] = [
		["a click on a row", (app) => app.row(MAIN_B)],
		["a jump", (app) => app.jump()],
	];
	const editors: [string, boolean][] = [
		["without edits", false],
		["with edits", true],
	];
	const cases = ways.flatMap(([way, go]) =>
		editors.map(([kind, edits]) => [way, kind, go, edits] as const),
	);

	it.each(cases)(
		"%s of a loaded workspace asks once (%s) and opens only that session",
		async (_way, _kind, go, edits) => {
			hasEdits = edits;
			const app = setup();
			await app.hydrate();

			await go(app);
			await answer(app, "proceed", "proceed");

			expect(backend.created).toEqual([MAIN_B]);
			expect(app.shown()).toBe(MAIN_B);
			expect(app.panes(MAIN_B)).toEqual(["t1"]);
			expect(app.savedNote(FEATURE_B)).toBe(`saved ${FEATURE_B}`);
			expect(asked).toBe(1);
		},
	);

	it.each(ways)(
		"%s of a loaded workspace that is canceled changes nothing",
		async (_way, go) => {
			hasEdits = true;
			const app = setup();
			await app.hydrate();

			await go(app);
			await answer(app, "cancel");

			expect(asked).toBe(1);
			expect(app.shown()).toBeNull();
			expect(backend.created).toEqual([]);
			await app.header();
			expect(app.shown()).toBe(FEATURE_B);
		},
	);

	it.each(ways)(
		"%s of a workspace that is not loaded asks again after the load",
		async (_way, go) => {
			const app = setup();

			await go(app);
			await answer(app, "proceed");
			expect(app.shown()).toBe(FEATURE_B);
			expect(asked).toBe(2);
			await answer(app, "proceed");

			expect(asked).toBe(2);
			expect(app.shown()).toBe(MAIN_B);
			expect(backend.created).toEqual([FEATURE_B, MAIN_B]);
		},
	);

	it("a click on another row of the workspace on the screen asks once", async () => {
		const app = setup();
		await app.header();

		await app.row(MAIN_B);
		await answer(app, "proceed", "proceed");

		expect(asked).toBe(1);
		expect(app.shown()).toBe(MAIN_B);
	});
});

describe("what was reported to a session", () => {
	it("stays when a click on the header opens it", async () => {
		const app = setup();
		await app.hydrate();
		await app.report("workflow");
		await app.report("mcp");

		await app.header();

		expect(app.panes(FEATURE_B)).toEqual(["t1"]);
		expect(app.reports()).toEqual(["workflow", "mcp"]);
	});

	describe.each([
		["waits", false],
		["is open", true],
	])("when a click on its row selects it and it %s", (_name, isOpen) => {
		it.each<[string, ("workflow" | "mcp")[], string[]]>([
			["goes if the agent reported too", ["workflow", "mcp"], []],
			["stays if only the workflow did", ["workflow"], ["workflow"]],
		])("%s", async (_n, reported, left) => {
			const app = setup();
			await app.hydrate();
			if (isOpen) {
				await app.header();
				await app.header(A);
			}
			for (const source of reported) await app.report(source);

			await app.row(FEATURE_B);

			expect(app.panes(FEATURE_B)).toEqual(["t1"]);
			expect(app.reports()).toEqual(left);
		});
	});
});

it("a saved terminal without a pane is not started", async () => {
	const saved = savedB();
	const session = saved.snapshot.worktreeSessions[1];
	session.processSessions.push({
		...session.processSessions[0],
		id: "left out",
	});
	const app = setup({ saved });

	await app.header();

	expect(app.panes(FEATURE_B)).toEqual(["t1"]);
	expect(backend.created).toEqual([FEATURE_B]);
});
