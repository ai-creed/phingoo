import { fireEvent, screen } from "@testing-library/react";
import { createElement, useEffect, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../helpers/app-hooks";
import { everyOrder } from "../helpers/every-order";
import { backend } from "../helpers/fake-desktop";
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
function useOpenFile({
	activeWorkspaceId,
	workspaceState,
	dispatch,
}: UseActiveWorkspace) {
	const worktreeId = workspaceState.selectedWorktreeId;
	const [reloadKey, setReloadKey] = useState(0);
	useEffect(() => setReloadKey((key) => key + 1), [worktreeId]);
	if (activeWorkspaceId !== B || !worktreeId) return null;
	return createElement(InlineEditor, {
		workspaceId: B,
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

it("unsaved text in a worktree that is not listed after the move goes, and no other file gets it", async () => {
	const app = await start(LINKED);
	await typeText(app, "typed");
	moveFolder();
	const listedAgain = backend.worktrees[B];
	backend.worktrees[B] = [worktree(NEW_MAIN, true)];

	await app.add(NEW_MAIN);

	expect(app.active()).toBe(B);
	expect(isAsked()).toBe(false);
	expect(text()).toBe("of the main one");
	expect([...backend.unsaved]).toEqual([]);
	await save(app);
	expect(backend.files[readme(NEW_MAIN)].content).toBe("of the main one");

	backend.worktrees[B] = listedAgain;
	await app.refresh();
	await app.row(B, NEW_LINKED);
	expect(text()).toBe("of the linked one");
});

it("a refresh goes on after an add that fails", async () => {
	const app = await start(MAIN);
	const added = "/work/new";
	backend.worktrees[B] = [...backend.worktrees[B], worktree(added, false)];
	backend.holds = ["open"];
	await app.add("/no/repository");
	await app.refresh();
	expect(app.session(B, added)).toBeUndefined();

	await app.release();

	expect(app.session(B, added)).toBeDefined();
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
