import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewCommentService } from "../../../services/review/review-comment-service";
import { renderApp } from "../helpers/app-hooks";
import { fromTerminal } from "../helpers/auto-runs-main";
import { backend } from "../helpers/fake-desktop";
import {
	commentIn,
	startReviewComments,
	useDiffView,
} from "../helpers/open-diff";
import {
	dormantWorkspace,
	loadedWorkspace,
	savedWithTerminals,
	worktree,
} from "../helpers/saved-workspace";

const A = "workspace:A";
const B = "workspace:B";
const MAIN_A = "/repos/A";
const [MAIN, LINKED] = ["/repos/B", "/repos/B/.worktrees/f"];
const [NARROW, WIDE] = [700, 1200];

let service: ReviewCommentService;
let terminal: HTMLInputElement;
beforeEach(() => {
	backend.reset();
	backend.folders = { [MAIN_A]: A, [MAIN]: B };
	backend.worktrees = {
		[A]: [worktree(MAIN_A, true)],
		[B]: [worktree(MAIN, true), worktree(LINKED, false)],
	};
	service = startReviewComments();
	vi.spyOn(window, "confirm").mockReturnValue(true);
	terminal = document.body.appendChild(document.createElement("input"));
});
afterEach(() => {
	terminal.remove();
	vi.restoreAllMocks();
});

type App = ReturnType<typeof renderApp>;

const openView = (app: App, workspaceId = B, worktreeId = LINKED) =>
	app.dispatch(workspaceId, { type: "session/openViewer", worktreeId });
const closeView = (app: App) =>
	app.dispatch(B, { type: "session/closeViewer", worktreeId: LINKED });
const fields = () => [
	...document.querySelectorAll<HTMLTextAreaElement>(
		".shell-inline-thread__textarea",
	),
];
const field = () => {
	expect(fields()).toHaveLength(1);
	return fields()[0];
};
const click = (app: App, name: string) =>
	app.does(() => fireEvent.click(screen.getByRole("button", { name })));
const type = (app: App, value: string, into = field) =>
	app.does(() => fireEvent.change(into(), { target: { value } }));

/** The comment of the linked session of B is being edited there. */
const editing = async (workAreaWidth = WIDE) => {
	const comment = await commentIn(service, LINKED, "old");
	const app = renderApp(
		[
			loadedWorkspace(A, backend.worktrees[A]),
			dormantWorkspace(savedWithTerminals(B, MAIN, [MAIN, LINKED], MAIN)),
		],
		{ useAlso: useDiffView, workAreaWidth },
	);
	await app.header(B);
	await app.row(B, LINKED);
	const board = await app.openBoard({
		supervisor: fromTerminal(app.panes(B, LINKED)[0]!),
	});
	await openView(app);
	await click(app, "Edit comment");
	expect(document.activeElement).toBe(field());
	await type(app, "typed");
	return { app, board, comment };
};
type Editing = Awaited<ReturnType<typeof editing>>;

const ways: [string, number, (started: Editing) => Promise<unknown>][] = [
	["go to its session, on the screen", NARROW, ({ board }) => board.press()],
	["closing the file view", WIDE, ({ app }) => closeView(app)],
	[
		"the row of another session and back",
		WIDE,
		async ({ app }) => {
			await app.row(B, MAIN);
			await app.row(B, LINKED);
		},
	],
	[
		"another workspace and back",
		WIDE,
		async ({ app }) => {
			await app.header(A);
			await app.header(B);
		},
	],
	[
		"a jump to the main session, and one back",
		WIDE,
		async ({ app, board }) => {
			await app.jump(B);
			await board.press();
		},
	],
	[
		"the row of another session, then go to",
		NARROW,
		async ({ app, board }) => {
			await app.row(B, MAIN);
			await board.press();
		},
	],
];

describe("an unsaved edit of a review comment", () => {
	it.each(ways)(
		"is still there after %s, and leaves the focus alone",
		async (_, width, leave) => {
			const started = await editing(width);
			terminal.focus();

			await leave(started);
			await openView(started.app);

			expect(field().value).toBe("typed");
			expect(document.activeElement).toBe(terminal);
			expect(window.confirm).not.toHaveBeenCalled();
			expect(screen.queryByRole("dialog")).toBeNull();
			expect(service.listByWorktree(LINKED)).toMatchObject([{ body: "old" }]);
		},
	);

	it.each<[string, string, (app: App) => Promise<void>]>([
		["Cancel", "old", (app) => click(app, "Cancel")],
		[
			"Escape",
			"old",
			(app) => app.does(() => fireEvent.keyDown(field(), { key: "Escape" })),
		],
		["Save", "typed", (app) => click(app, "Save")],
	])("ends with %s, also once it has come back", async (_, body, end) => {
		const { app } = await editing();
		await closeView(app);
		await openView(app);

		await end(app);

		for (const again of [() => {}, () => closeView(app)]) {
			await again();
			await openView(app);
			expect(fields()).toEqual([]);
			expect(screen.getByText(body)).toBeInTheDocument();
		}
		await click(app, "Edit comment");
		expect(field().value).toBe(body);
	});

	it("does not come back with a comment that was deleted", async () => {
		const { app, comment } = await editing();
		await closeView(app);
		await app.does(() => service.delete(comment.id));
		await app.does(() => service.restore(comment));
		await openView(app);

		expect(fields()).toEqual([]);
		expect(screen.getByText("old")).toBeInTheDocument();
	});

	it("does not come back if the comment is deleted while another session is on the screen", async () => {
		const { app, comment } = await editing();
		await app.row(B, MAIN);
		await service.delete(comment.id);
		await app.row(B, LINKED);
		await app.does(() => service.restore(comment));

		expect(fields()).toEqual([]);
		expect(screen.getByText("old")).toBeInTheDocument();
	});

	it("goes on when an agent marks its comment addressed meanwhile", async () => {
		const { app, comment } = await editing();
		await closeView(app);
		await app.does(() => service.markAddressed(comment.id));
		await openView(app);

		expect(field().value).toBe("typed");
		await click(app, "Save");
		expect(field().value).toBe("typed");
		await click(app, "Cancel");
		expect(screen.getByText("old")).toBeInTheDocument();
	});

	it.each([
		[true, [] as string[]],
		[false, ["typed"]],
	])(
		"that is being saved while the file view closes: saved is %s",
		async (isSaved, left) => {
			const { app } = await editing();
			const update = service.update.bind(service);
			let answer = () => {};
			vi.spyOn(service, "update").mockImplementation(async (id, patch) => {
				await new Promise<void>((resolve) => (answer = resolve));
				return isSaved ? update(id, patch) : { ok: false, error: "not_found" };
			});
			await click(app, "Save");
			await closeView(app);
			await openView(app);

			await app.does(() => answer());

			expect(fields().map(({ value }) => value)).toEqual(left);
		},
	);

	it("does not mix with that of another comment, session or workspace", async () => {
		await commentIn(service, MAIN, "in main");
		await commentIn(service, MAIN_A, "in A");
		const { app } = await editing();
		await app.does(() => commentIn(service, LINKED, "second", 5));
		await click(app, "Edit comment");
		await type(app, "typed second", () => fields()[1]);
		const edits: [string, string, string][] = [
			[B, MAIN, "typed in main"],
			[A, MAIN_A, "typed in A"],
		];
		for (const [workspaceId, worktreeId, text] of edits) {
			await app.row(workspaceId, worktreeId);
			await openView(app, workspaceId, worktreeId);
			await click(app, "Edit comment");
			await type(app, text);
		}

		for (const [workspaceId, worktreeId, text] of edits) {
			await app.row(workspaceId, worktreeId);
			expect(field().value).toBe(text);
			await click(app, "Cancel");
		}
		await app.row(B, LINKED);
		expect(fields().map(({ value }) => value)).toEqual([
			"typed",
			"typed second",
		]);
	});
});
