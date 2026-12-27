import { renameSync } from "node:fs";
import { join } from "node:path";
import { fireEvent, screen } from "@testing-library/react";
import { createElement, useEffect, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCloseGate } from "../../../electron/main/close-gate";
import { renderApp } from "../helpers/app-hooks";
import { everyOrder } from "../helpers/every-order";
import { backend, desktopClient } from "../helpers/fake-desktop";
import { git, makeRepository, useRealGit } from "../helpers/real-git";
import {
	dormantWorkspace,
	loadedWorkspace,
	savedWithTerminals,
	worktree,
} from "../helpers/saved-workspace";
import type { UseActiveWorkspace } from "../../../src/app/hooks/use-active-workspace";
import { InlineEditor } from "../../../src/features/viewer/components/InlineEditor";
import { hasInlineEditorsRegistered } from "../../../src/features/viewer/inline-editor-registry";

vi.mock("@monaco-editor/react", async () => {
	const { fakeMonaco } = await import("../helpers/fake-monaco");
	return { __esModule: true, default: fakeMonaco };
});

const A = "workspace:A";
const B = "workspace:B";
const MAIN_A = "/repos/A";
const MAIN = "/repos/B";
const LINKED = "/repos/B/.worktrees/f";
const NEW_MAIN = "/new/B";
const NEW_LINKED = "/new/B/.worktrees/f";

const listed = (main: string, linked: string) => [
	worktree(main, true),
	worktree(linked, false),
];
const readme = (folder: string) => `${folder}/README.md`;

/** The file that each session of B has open, as App shows it. */
function useOpenFile(
	{ activeWorkspaceId, workspaceState, dispatch }: UseActiveWorkspace,
	workspaceId = B,
) {
	const worktreeId = workspaceState.selectedWorktreeId;
	const [reloadKey, setReloadKey] = useState(0);
	useEffect(() => setReloadKey((key) => key + 1), [worktreeId]);
	if (activeWorkspaceId !== workspaceId || !worktreeId) return null;
	return createElement(InlineEditor, {
		workspaceId,
		worktreeId,
		relativePath: "README.md",
		resolvedTheme: "dark",
		reloadKey,
		pendingReveal:
			workspaceState.sessionsByWorktreeId[worktreeId].pendingReveal,
		onConsumePendingReveal: () =>
			dispatch({ type: "session/consumePendingReveal", worktreeId }),
	});
}

/** B is on the screen, with the README.md of `shown` open. */
async function start(shown: string, root = MAIN) {
	backend.folders = { [MAIN_A]: A, [MAIN]: B, [root]: B };
	backend.worktrees = {
		[A]: [worktree(MAIN_A, true)],
		[B]: listed(MAIN, LINKED),
	};
	backend.files = {
		[readme(MAIN)]: { content: "of the main one", mtimeMs: 1 },
		[readme(LINKED)]: { content: "of the linked one", mtimeMs: 1 },
	};
	const app = renderApp(
		[
			loadedWorkspace(A, backend.worktrees[A]),
			dormantWorkspace(savedWithTerminals(B, root, [MAIN, LINKED], shown)),
		],
		{ useAlso: useOpenFile },
	);
	await app.header(B);
	return app;
}
type App = Awaited<ReturnType<typeof start>>;

/** The operator renames the folder of the repository outside the app. */
function moveFolder() {
	delete backend.folders[MAIN];
	backend.folders[NEW_MAIN] = B;
	backend.worktrees[B] = backend.worktrees[B].map(({ id, isMain }) =>
		worktree(id.replace(MAIN, NEW_MAIN), isMain),
	);
	backend.files = Object.fromEntries(
		Object.entries(backend.files).map(([path, file]) => [
			path.replace(MAIN, NEW_MAIN),
			file,
		]),
	);
}

const monaco = () => screen.getByTestId<HTMLTextAreaElement>("monaco");
const text = () => monaco().value;
const typeText = (app: App, value: string) =>
	app.does(() => fireEvent.change(monaco(), { target: { value } }));
const save = (app: App) =>
	app.does(() => fireEvent.keyDown(monaco(), { key: "s", metaKey: true }));
const press = (app: App, name: string) =>
	app.does(() => fireEvent.click(screen.getByRole("button", { name })));
const isAsked = () => screen.queryByRole("button", { name: "Cancel" }) !== null;

beforeEach(() => backend.reset());

describe.each([
	["main", MAIN, NEW_MAIN],
	["linked", LINKED, NEW_LINKED],
])("a file of the %s worktree is open when its folder moves", (_, was, is) => {
	it("keeps its unsaved text, unasked, and saves it at the new path", async () => {
		const app = await start(was);
		await typeText(app, "typed");
		moveFolder();

		await app.add(NEW_MAIN);

		expect(app.state(B)?.selectedWorktreeId).toBe(is);
		expect(isAsked()).toBe(false);
		expect(text()).toBe("typed");
		expect([...backend.unsaved]).toEqual([readme(is)]);

		await app.refresh();
		await save(app);

		expect(backend.files[readme(is)].content).toBe("typed");
		expect(Object.keys(backend.files)).toHaveLength(2);
		expect([...backend.unsaved]).toEqual([]);
		expect(text()).toBe("typed");
	});

	it("is read again when nothing was typed", async () => {
		const app = await start(was);
		moveFolder();
		backend.files[readme(is)] = { content: "written since", mtimeMs: 2 };

		await app.add(NEW_MAIN);
		expect(text()).toBe("written since");

		await typeText(app, "typed");
		await save(app);
		expect(backend.files[readme(is)].content).toBe("typed");
	});
});

describe("unsaved text in a workspace whose folder has moved", () => {
	it("stays with its file and is not shown for the same file of another worktree", async () => {
		const app = await start(LINKED);
		await typeText(app, "typed");
		moveFolder();
		await app.add(NEW_MAIN);

		// Does not ask, so the editor changes its file with the text unsaved.
		await app.voice(NEW_MAIN);

		expect(text()).toBe("of the main one");
		expect([...backend.unsaved]).toEqual([]);
	});

	it("is asked about before another session is shown", async () => {
		const app = await start(LINKED);
		await typeText(app, "typed");
		moveFolder();
		await app.add(NEW_MAIN);

		await app.row(B, NEW_MAIN);
		expect(isAsked()).toBe(true);
		await press(app, "Save");

		expect(backend.files[readme(NEW_LINKED)].content).toBe("typed");
		expect(text()).toBe("of the main one");
	});

	it("goes along a second time", async () => {
		const app = await start(LINKED);
		await typeText(app, "typed");
		moveFolder();
		await app.add(NEW_MAIN);
		backend.folders = { [MAIN_A]: A, [MAIN]: B };
		backend.worktrees[B] = listed(MAIN, LINKED);
		backend.files = { [readme(LINKED)]: backend.files[readme(NEW_LINKED)] };

		await app.add(MAIN);
		await save(app);

		expect(backend.files[readme(LINKED)].content).toBe("typed");
	});

	it("stays when only the root of the workspace changes", async () => {
		const app = await start(LINKED, LINKED);
		await typeText(app, "typed");

		await app.add(MAIN);

		expect(app.entry(B).repository.rootPath).toBe(MAIN);
		expect(isAsked()).toBe(false);
		expect(text()).toBe("typed");
	});

	it("stays when only another worktree has moved", async () => {
		const app = await start(MAIN);
		await typeText(app, "typed");
		backend.worktrees[B] = listed(MAIN, "/work/f");
		backend.folders["/work/f"] = B;

		await app.add("/work/f");

		expect(isAsked()).toBe(false);
		expect(text()).toBe("typed");
		await save(app);
		expect(backend.files[readme(MAIN)].content).toBe("typed");
	});

	it("is saved again after a save that the move has overtaken", async () => {
		const app = await start(LINKED);
		await typeText(app, "typed");
		backend.holds = ["save file"];
		await save(app);
		moveFolder();
		await app.add(NEW_MAIN);
		backend.holds = [];
		await app.release();

		expect(text()).toBe("typed");
		expect([...backend.unsaved]).toEqual([readme(NEW_LINKED)]);

		// The first save has changed the file.
		await typeText(app, "typed more");
		await save(app);
		await press(app, "Overwrite");
		expect(backend.files[readme(NEW_LINKED)].content).toBe("typed more");
		expect([...backend.unsaved]).toEqual([]);
	});

	it("is saved after a save that failed because the folder was just being added", async () => {
		const app = await start(LINKED);
		await typeText(app, "typed");
		moveFolder();
		backend.holds = ["list worktrees"];
		await app.add(NEW_MAIN);
		await save(app);
		expect(screen.getByRole("status").textContent).toContain("Save failed");

		await app.release();
		await save(app);

		expect(backend.files[readme(NEW_LINKED)].content).toBe("typed");
	});

	it("can still overwrite what the open question about a conflict is about", async () => {
		const app = await start(LINKED);
		await typeText(app, "typed");
		backend.files[readme(LINKED)] = { content: "by an agent", mtimeMs: 5 };
		await save(app);
		moveFolder();
		await app.add(NEW_MAIN);

		await press(app, "Overwrite");

		expect(backend.files[readme(NEW_LINKED)].content).toBe("typed");
	});

	it("stays when the operator was just being asked about it", async () => {
		const app = await start(LINKED);
		await typeText(app, "typed");
		await app.header(A);
		expect(isAsked()).toBe(true);
		moveFolder();

		await app.add(NEW_MAIN);

		expect(isAsked()).toBe(false);
		expect(app.active()).toBe(B);
		expect(text()).toBe("typed");
	});

	it("does not keep the editor from showing a line", async () => {
		const app = await start(LINKED);
		await typeText(app, "typed");
		moveFolder();
		await app.add(NEW_MAIN);

		await app.dispatch(B, {
			type: "session/selectFileAtLocation",
			worktreeId: NEW_LINKED,
			relativePath: "README.md",
			revealLine: 7,
			transient: false,
		});

		expect(app.session(B, NEW_LINKED)?.pendingReveal).toBeNull();
		expect(monaco().dataset.line).toBe("7");
	});

	it("leaves nothing behind when the editor closes", async () => {
		const app = await start(LINKED);
		await typeText(app, "typed");
		moveFolder();
		await app.add(NEW_MAIN);

		app.unmount();

		expect([...backend.unsaved]).toEqual([]);
		expect(hasInlineEditorsRegistered()).toBe(false);
	});
});

describe("unsaved text in a worktree that git does not list after the move", () => {
	const message = (main = NEW_MAIN) =>
		`"${LINKED}" has unsaved text, and git does not find that worktree in the new folder. Discard the edit, or run git worktree repair "${main}/.worktrees/f" in "${main}", then add the folder again.`;
	const expectHeld = (app: App) => {
		expect(app.active()).toBe(B);
		expect(app.state(B)?.selectedWorktreeId).toBe(LINKED);
		expect(app.entry(B).repository.rootPath).toBe(MAIN);
		expect(app.panes(B, LINKED)).toEqual(["t1"]);
		expect([...backend.running.keys()]).toEqual(["t1"]);
		expect(text()).toBe("typed");
		expect([...backend.unsaved]).toEqual([readme(LINKED)]);
		expect(backend.rebased).toEqual([]);
	};
	const expectFollowed = (app: App) => {
		expect(app.banner()).toBeNull();
		expect(app.entry(B).repository.rootPath).toBe(NEW_MAIN);
		expect(app.state(B)?.sessionsByWorktreeId[LINKED]).toBeUndefined();
	};
	/** The move, with git listing only the main worktree since. */
	const hold = async () => {
		const app = await start(LINKED);
		await typeText(app, "typed");
		moveFolder();
		const whole = backend.worktrees[B];
		backend.worktrees[B] = [worktree(NEW_MAIN, true)];
		await app.add(NEW_MAIN);
		return { app, listAgain: () => (backend.worktrees[B] = whole) };
	};

	it("keeps the workspace where it is and says what to do", async () => {
		const { app } = await hold();

		expect(app.failures).toEqual([message()]);
		expect(app.banner()).toBe(message());
		expect(isAsked()).toBe(false);
		expectHeld(app);
	});

	it("stays through refreshes, which say it only once", async () => {
		const { app } = await hold();
		await app.refresh();
		expect(app.banner()).toBe(message());
		await app.dismissBanner();

		await app.refresh();
		await app.refresh();

		expect(app.banner()).toBeNull();
		expectHeld(app);
	});

	it("stays when it cannot be saved", async () => {
		const { app } = await hold();

		await save(app);

		expect(screen.getByRole("status").textContent).toContain("Save failed");
		expectHeld(app);
	});

	it("stays when the operator is asked about it and cancels", async () => {
		const { app } = await hold();
		await app.header(A);
		expect(isAsked()).toBe(true);

		await press(app, "Cancel");

		expect(app.banner()).toBe(message());
		expectHeld(app);
	});

	it("still keeps the window from closing", async () => {
		const gate = createCloseGate();
		vi.spyOn(desktopClient.app, "setEditorDirty").mockImplementation(
			async (edit) => gate.setDirty(edit),
		);
		let close = (_event: { preventDefault: () => void }) => {};
		const webContents = { send: vi.fn() };
		gate.attach({
			on: (_, listener) => (close = listener),
			webContents,
			destroy: () => {},
		});
		const { app } = await hold();
		await app.refresh();

		const preventDefault = vi.fn();
		close({ preventDefault });
		gate.confirmClose({ proceed: false });

		expect(preventDefault).toHaveBeenCalled();
		expect(webContents.send).toHaveBeenCalledWith("app:requestClose", {
			keys: [`${B}|${LINKED}|README.md`],
		});
		vi.restoreAllMocks();
	});

	it.each<[string, (app: App) => Promise<void>]>([
		["a refresh", (app) => app.refresh()],
		["the next add", (app) => app.add(NEW_MAIN)],
	])("goes along with %s once git lists it again", async (_, act) => {
		const { app, listAgain } = await hold();
		listAgain();

		await act(app);

		expectFollowed(app);
		expect(app.state(B)?.selectedWorktreeId).toBe(NEW_LINKED);
		expect(app.panes(B, NEW_LINKED)).toEqual(["t1"]);
		expect(text()).toBe("typed");
		await save(app);
		expect(backend.files[readme(NEW_LINKED)].content).toBe("typed");
		expect([...backend.unsaved]).toEqual([]);
	});

	it("holds nothing up once it is discarded, and no other file gets it", async () => {
		const { app, listAgain } = await hold();
		await app.header(A);
		await press(app, "Discard");
		expect(app.active()).toBe(A);

		await app.add(NEW_MAIN);

		expectFollowed(app);
		expect(app.active()).toBe(B);
		expect(text()).toBe("of the main one");
		expect([...backend.unsaved]).toEqual([]);
		listAgain();
		await app.refresh();
		await app.row(B, NEW_LINKED);
		expect(text()).toBe("of the linked one");
		expect(app.session(B, NEW_LINKED)?.note).toBe(`saved ${LINKED}`);
	});

	it("is held again by a second move, which names the folder of now", async () => {
		const { app } = await hold();
		const third = "/third/B";
		backend.folders = { [MAIN_A]: A, [third]: B };
		backend.worktrees[B] = [worktree(third, true)];

		await app.add(third);

		expect(app.banner()).toBe(message(third));
		expectHeld(app);
		backend.worktrees[B] = listed(third, `${third}/.worktrees/f`);
		await app.refresh();
		expect(app.banner()).toBeNull();
		expect(app.entry(B).repository.rootPath).toBe(third);
		expect(text()).toBe("typed");
	});

	it("is not held for text in another workspace", async () => {
		const app = await start(LINKED);
		await app.header(A);
		moveFolder();
		backend.worktrees[B] = [worktree(NEW_MAIN, true)];

		await app.add(NEW_MAIN);

		expectFollowed(app);
		expect(app.failures).toEqual([]);
	});

	it("goes along after the command of the message, with real git", async () => {
		const real = useRealGit();
		try {
			const [main, moved] = [join(real.dir, "B"), join(real.dir, "N")];
			makeRepository(main, join(main, "trees", "f"));
			const id = await real.workspaceAt(main);
			const app = renderApp(
				[
					dormantWorkspace(
						savedWithTerminals(
							id,
							main,
							[main, join(main, "trees", "f")],
							join(main, "trees", "f"),
						),
					),
				],
				{ useAlso: (workspaces) => useOpenFile(workspaces, id) },
			);
			for (const folder of [main, moved]) {
				backend.files[readme(join(folder, "trees", "f"))] = {
					content: "",
					mtimeMs: 1,
				};
			}
			await app.header(id);
			await typeText(app, "typed");
			renameSync(main, moved);
			await app.add(moved);
			const [, worktreePath, folder] = app
				.banner()!
				.match(/git worktree repair "(.+?)" in "(.+?)"/)!;

			git(folder, "worktree", "repair", worktreePath);
			await app.add(folder);

			expect(app.banner()).toBeNull();
			expect(text()).toBe("typed");
			await save(app);
			expect(backend.files[readme(join(moved, "trees", "f"))].content).toBe(
				"typed",
			);
			app.unmount();
		} finally {
			real.clean();
		}
	});
});

describe("a refresh around the add of a folder that has moved", () => {
	it.each([
		["with both worktrees", false],
		["with one that is gone, whose terminal it stops", true],
	])("ends no session, %s, in any order", async (_what, isLinkedGone) => {
		const runs = await everyOrder(async (choose) => {
			backend.reset();
			const app = await start(MAIN);
			await app.row(B, LINKED);
			await app.row(B, MAIN);
			await typeText(app, "typed");
			const terminals = app.panes(B, MAIN);
			if (isLinkedGone) backend.worktrees[B] = [worktree(MAIN, true)];
			backend.holds = ["open", "list worktrees", "stop terminal"];

			const steps = [
				[() => app.refresh()],
				[async () => moveFolder(), () => app.add(NEW_MAIN)],
			];
			const order: string[] = [];
			for (;;) {
				const waiting = steps.filter((left) => left.length > 0);
				const count = waiting.length + backend.held.length;
				if (count === 0) break;
				const at = choose(count);
				if (at < waiting.length) {
					order.push(`step ${steps.indexOf(waiting[at])}`);
					await waiting[at].shift()!();
				} else {
					const index = at - waiting.length;
					order.push(backend.held[index].call);
					await app.release(index);
				}
			}
			backend.holds = [];

			const left = () => ({
				order,
				root: app.entry(B).repository.rootPath,
				note: app.saved(B, NEW_MAIN)?.note,
				terminals: app.panes(B, NEW_MAIN),
				text: screen.queryByTestId<HTMLTextAreaElement>("monaco")?.value,
			});
			const whole = {
				order,
				root: NEW_MAIN,
				note: `saved ${MAIN}`,
				terminals,
				text: "typed",
			};
			expect(left()).toEqual(whole);
			await app.refresh();
			expect(left()).toEqual(whole);
			expect(app.entry(B).worktrees.map(({ id }) => id)).toEqual(
				isLinkedGone ? [NEW_MAIN] : [NEW_MAIN, NEW_LINKED],
			);
			expect(app.hidden()).toEqual([]);
			await save(app);
			expect(backend.files[readme(NEW_MAIN)].content).toBe("typed");
			app.unmount();
		});
		expect(runs).toBeGreaterThan(10);
	});
});
