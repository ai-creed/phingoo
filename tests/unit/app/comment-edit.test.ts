import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewCommentService } from "../../../services/review/review-comment-service";
import { renderApp } from "../helpers/app-hooks";
import { fromTerminal } from "../helpers/auto-runs-main";
import { backend, desktopClient } from "../helpers/fake-desktop";
import {
	commentIn,
	startComment,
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

const draft = async (app: App) => {
	await app.does(() => startComment());
	await type(app, "new");
	expect(document.activeElement).toBe(field());
};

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

describe("the draft of a new comment", () => {
	it.each(ways)(
		"is still there after %s, and leaves the focus alone",
		async (_, width, leave) => {
			const started = await editing(width);
			await click(started.app, "Cancel");
			await draft(started.app);
			terminal.focus();

			await leave(started);
			await openView(started.app);

			expect(field().value).toBe("new");
			expect(document.activeElement).toBe(terminal);
		},
	);

	it("takes the focus each time the operator opens one, also once it has come back", async () => {
		const { app } = await editing();
		await click(app, "Cancel");
		await draft(app);
		await closeView(app);
		await openView(app);
		terminal.focus();

		await app.does(() => startComment());

		expect(document.activeElement).toBe(field());
	});

	it("leaves the focus alone when it is drawn again", async () => {
		const { app } = await editing();
		await click(app, "Cancel");
		await draft(app);
		terminal.focus();

		await type(app, "new, and more");

		expect(document.activeElement).toBe(terminal);
	});
});

describe("the answer of a save", () => {
	const texts = () => fields().map(({ value }) => value);
	const reopen = async (app: App) => {
		await closeView(app);
		await openView(app);
	};
	const edit = async (app: App, text: string) => {
		await click(app, "Edit comment");
		await type(app, text);
	};
	const press = (app: App, key: string) =>
		app.does(() => fireEvent.keyDown(field(), { key }));

	/** "typed" is saved, or refused, and each answer is still under way. */
	const saving = async ({ isRefused = false, text = "typed" } = {}) => {
		const { app, board, comment } = await editing();
		if (isRefused) await app.does(() => service.markAddressed(comment.id));
		const answers: (() => void)[] = [];
		const update = service.update.bind(service);
		vi.spyOn(service, "update").mockImplementation(async (id, patch) => {
			const answer = await update(id, patch);
			await new Promise<void>((resolve) => answers.push(resolve));
			return answer;
		});
		await type(app, text);
		await press(app, "Enter");
		expect(answers).toHaveLength(1);
		const answer = (index = 0) => app.does(() => answers[index]());
		return { app, board, comment, answer };
	};
	type Saving = Awaited<ReturnType<typeof saving>>;
	const saved = () => service.listByWorktree(LINKED).map(({ body }) => body);

	it.each<[string, (started: Saving) => Promise<unknown>]>([
		["nothing happened since", async () => {}],
		["the file view was closed and opened", ({ app }) => reopen(app)],
		[
			"the field of a file view that was opened again has the focus",
			async ({ app }) => {
				await reopen(app);
				field().focus();
			},
		],
		[
			"a letter was typed and removed again",
			async ({ app }) => {
				await type(app, "typedx");
				await type(app, "typed");
			},
		],
	])("ends the edit if %s", async (_, meanwhile) => {
		const started = await saving();
		await meanwhile(started);
		expect(texts()).toEqual(["typed"]);

		await started.answer();

		expect(texts()).toEqual([]);
		expect(screen.getByText("typed")).toBeInTheDocument();
		expect(document.activeElement).toBe(screen.getByTestId("diff-editor"));
	});

	it("ends an edit whose text has spaces around it", async () => {
		const { answer } = await saving({ text: " typed \n" });

		await answer();

		expect(texts()).toEqual([]);
		expect(saved()).toEqual(["typed"]);
	});

	it.each<[string, string, (app: App, text: string) => Promise<unknown>]>([
		["is typed meanwhile", "typed, and more", type],
		["is a space, as before the next word", "typed ", type],
		[
			"is typed after the file view was opened again",
			"second",
			async (app, text) => {
				await reopen(app);
				await type(app, text);
			},
		],
		[
			"is that of an edit begun since, in the same thread",
			"second",
			async (app, text) => {
				await click(app, "Cancel");
				await edit(app, text);
			},
		],
		[
			"is that of an edit begun since, and the same as the saved one",
			"typed",
			async (app, text) => {
				await click(app, "Cancel");
				await edit(app, text);
			},
		],
	])("leaves text and focus alone if the text %s", async (_, text, typeOn) => {
		const { app, answer } = await saving();
		await typeOn(app, text);
		field().focus();

		await answer();

		expect(texts()).toEqual([text]);
		expect(document.activeElement).toBe(field());
		expect(saved()).toEqual(["typed"]);

		await type(app, `${text}, later`);
		await press(app, "Enter");
		await answer(1);
		expect(texts()).toEqual([]);
		expect(saved()).toEqual([`${text}, later`]);
	});

	it.each([
		["", async () => {}],
		[" after the file view was opened again", reopen],
	])("leaves the typed text if the save is refused%s", async (_, meanwhile) => {
		const { app, answer } = await saving({ isRefused: true });
		await meanwhile(app);
		await type(app, "typed, and more");
		field().focus();

		await answer();

		expect(texts()).toEqual(["typed, and more"]);
		expect(document.activeElement).toBe(field());
		expect(saved()).toEqual(["old"]);
	});

	it("is waited for by another Enter in the same thread, which keeps its text", async () => {
		const { app, answer } = await saving();
		await type(app, "typed, and more");
		await press(app, "Enter");
		expect(service.update).toHaveBeenCalledOnce();

		await answer();

		expect(texts()).toEqual(["typed, and more"]);
		expect(saved()).toEqual(["typed"]);
	});

	it.each([
		["in the order of the saves", [0, 1], ["second"]],
		["the other way round", [1, 0], []],
	])(
		"of two saves, one from each side of a closed file view, %s",
		async (_, [first, last], between) => {
			const { app, answer } = await saving();
			await reopen(app);
			await type(app, "second");
			await press(app, "Enter");

			await answer(first);
			expect(texts()).toEqual(between);
			await answer(last);

			expect(texts()).toEqual([]);
			expect(saved()).toEqual(["second"]);
		},
	);

	describe.each([
		["in the order of the saves", [0, 1]],
		["the other way round", [1, 0]],
	])("of an older save, %s", (_, order) => {
		it.each([
			["", false, ["second"]],
			[", which is refused", true, ["typed"]],
		])(
			"leaves its text if that is typed again after a newer save%s",
			async (_, isRefused, body) => {
				const { app, comment, answer } = await saving();
				await reopen(app);
				if (isRefused) await app.does(() => service.markAddressed(comment.id));
				await type(app, "second");
				await press(app, "Enter");
				await type(app, "typed");
				field().focus();

				for (const index of order) {
					await answer(index);
					expect(texts()).toEqual(["typed"]);
					expect(document.activeElement).toBe(field());
				}
				expect(saved()).toEqual(body);

				if (isRefused) await app.does(() => service.reopen(comment.id));
				await press(app, "Enter");
				await answer(2);
				expect(texts()).toEqual([]);
				expect(saved()).toEqual(["typed"]);
			},
		);
	});

	it.each<[string, string[], (started: Saving) => Promise<unknown>]>([
		["Cancel", ["typed"], ({ app }) => click(app, "Cancel")],
		["Escape", ["typed"], ({ app }) => press(app, "Escape")],
		[
			"a delete of its comment",
			[],
			({ app, comment }) => app.does(() => service.delete(comment.id)),
		],
	])("does not bring back an edit that ended with %s", async (_, body, end) => {
		const started = await saving();
		await end(started);
		expect(texts()).toEqual([]);

		await started.answer();
		await reopen(started.app);

		expect(texts()).toEqual([]);
		expect(saved()).toEqual(body);
	});

	it("leaves the edit of a comment that was deleted and restored", async () => {
		const { app, comment, answer } = await saving();
		await app.does(() => service.delete(comment.id));
		await app.does(() => service.restore(comment));
		await edit(app, "typed");

		await answer();

		expect(texts()).toEqual(["typed"]);
		expect(saved()).toEqual(["typed"]);
	});

	it("leaves the focus with a terminal that has it by then", async () => {
		const { answer } = await saving();
		terminal.focus();

		await answer();

		expect(texts()).toEqual([]);
		expect(document.activeElement).toBe(terminal);
	});
});

describe("the answer of a new comment or a delete", () => {
	const diff = () => screen.getByTestId("diff-editor");
	/** As with the mouse, which also focuses the button. */
	const pressButton = (app: App, name: string, index = 0) =>
		app.does(() => {
			const button = screen.getAllByRole("button", { name })[index];
			button.focus();
			fireEvent.click(button);
		});
	const hold = (method: "create" | "delete") => {
		let answer = () => {};
		const call = service[method].bind(service) as (
			...args: unknown[]
		) => Promise<unknown>;
		vi.spyOn(service, method).mockImplementation((async (
			...args: unknown[]
		) => {
			const done = await call(...args);
			await new Promise<void>((resolve) => (answer = resolve));
			return done;
		}) as never);
		return (app: App) => app.does(() => answer());
	};
	const actions: [string, "create" | "delete", (app: App) => Promise<void>][] =
		[
			[
				"Enter in a new comment",
				"create",
				async (app) => {
					await draft(app);
					await app.does(() => fireEvent.keyDown(field(), { key: "Enter" }));
				},
			],
			[
				"Save of a new comment",
				"create",
				async (app) => {
					await draft(app);
					await pressButton(app, "Save");
				},
			],
			["Delete", "delete", (app) => pressButton(app, "Delete comment")],
		];

	describe.each(actions)("%s", (_, method, act) => {
		const acting = async () => {
			const { app, board } = await editing();
			await click(app, "Cancel");
			await app.does(() => commentIn(service, LINKED, "another", 5));
			const answer = hold(method);
			await act(app);
			expect(service[method]).toHaveBeenCalledOnce();
			return { app, board, answer };
		};

		it("gives the focus to the diff", async () => {
			const { app, answer } = await acting();

			await answer(app);

			expect(fields()).toEqual([]);
			expect(document.activeElement).toBe(diff());
		});

		it("leaves it with the terminal that a jump went to", async () => {
			const { app, board, answer } = await acting();
			await board.press();
			expect(app.jumped.at(-1)).toBe("close the board");
			expect(diff()).toBeInTheDocument();
			terminal.focus();

			await answer(app);

			expect(document.activeElement).toBe(terminal);
		});

		it("leaves it with another comment that is being edited", async () => {
			const { app, answer } = await acting();
			await app.does(() =>
				fireEvent.click(
					screen.getAllByRole("button", { name: "Edit comment" })[0],
				),
			);
			const edited = document.activeElement;
			expect(edited?.tagName).toBe("TEXTAREA");

			await answer(app);

			expect(document.activeElement).toBe(edited);
		});
	});

	it("comes before the thread of a deleted comment has gone", async () => {
		const { app } = await editing();
		await click(app, "Cancel");
		const client = desktopClient.reviewComments as unknown as {
			list: (worktreeId: string) => Promise<unknown>;
		};
		const { list } = client;
		let answer = () => {};
		client.list = async (worktreeId) => {
			await new Promise<void>((resolve) => (answer = resolve));
			return list(worktreeId);
		};
		await pressButton(app, "Delete comment");
		expect(screen.getByText("old")).toBeInTheDocument();
		expect(document.activeElement).toBe(diff());

		await app.does(() => answer());

		expect(screen.queryByText("old")).toBeNull();
		expect(document.activeElement).toBe(diff());
	});
});

describe("the text of a comment that was just saved", () => {
	/** Every list has the comments of the moment in which it was asked for. */
	const holdLists = () => {
		const answers: (() => void)[] = [];
		const { list } = desktopClient.reviewComments;
		vi.spyOn(desktopClient.reviewComments, "list").mockImplementation(
			async (worktreeId) => {
				const answer = await list(worktreeId);
				await new Promise<void>((resolve) => answers.push(resolve));
				return answer;
			},
		);
		return answers;
	};
	const release = (app: App, answers: (() => void)[]) =>
		app.does(() => answers.splice(0).forEach((answer) => answer()));
	/** Presses the button in the moment in which the page has it. */
	const pressAsSoonAsThere = (name: string) => {
		const observer = new MutationObserver(() => {
			const button = screen.queryByRole("button", { name });
			if (!button) return;
			observer.disconnect();
			button.click();
		});
		observer.observe(document.body, { childList: true, subtree: true });
	};
	const save = (app: App) =>
		app.does(() => fireEvent.keyDown(field(), { key: "Enter" }));
	const bodies = () =>
		[...document.querySelectorAll(".shell-inline-thread__body")].map(
			({ textContent }) => textContent,
		);
	const saved = () => service.listByWorktree(LINKED).map(({ body }) => body);

	it("is what Edit offers, and what is saved again", async () => {
		const { app } = await editing();
		const lists = holdLists();
		pressAsSoonAsThere("Edit comment");

		await save(app);
		await release(app, lists);

		expect(field().value).toBe("typed");
		await save(app);
		await release(app, lists);
		expect(saved()).toEqual(["typed"]);
		expect(bodies()).toEqual(["typed"]);
	});

	it("is what Undo brings back after a delete", async () => {
		const { app } = await editing();
		const lists = holdLists();
		pressAsSoonAsThere("Delete comment");

		await save(app);
		await release(app, lists);
		expect(saved()).toEqual([]);
		await click(app, "Undo");

		expect(saved()).toEqual(["typed"]);
	});

	it("stays when a list from before the save comes after it", async () => {
		const { app } = await editing();
		const lists = holdLists();
		await app.does(() => commentIn(service, MAIN, "in main"));
		const [older] = lists.splice(0);

		await save(app);
		await release(app, lists);
		expect(bodies()).toEqual(["typed"]);
		await app.does(older);

		expect(bodies()).toEqual(["typed"]);
	});

	it("does not come to another session that is on the screen by then", async () => {
		await commentIn(service, MAIN, "in main");
		const { app } = await editing();
		const update = service.update.bind(service);
		let answer = () => {};
		vi.spyOn(service, "update").mockImplementationOnce(async (id, patch) => {
			await new Promise<void>((resolve) => (answer = resolve));
			return update(id, patch);
		});
		await save(app);
		await app.row(B, MAIN);
		await openView(app, B, MAIN);

		await app.does(() => answer());

		expect(bodies()).toEqual(["in main"]);
		await app.row(B, LINKED);
		expect(bodies()).toEqual(["typed"]);
	});
});
