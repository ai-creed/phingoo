import { screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import type { UseActiveWorkspace } from "../../../src/app/hooks/use-active-workspace";
import { NewWorktreeDialog } from "../../../src/features/workspace/components/NewWorktreeDialog";
import { renderApp } from "../helpers/app-hooks";
import { fromTerminal } from "../helpers/auto-runs-main";
import { changesNothing } from "../helpers/changes-nothing";
import { backend } from "../helpers/fake-desktop";
import {
	press,
	readme,
	text,
	typeText,
	useFileView,
} from "../helpers/open-editor";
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
const SUPERVISOR = "t-before";
const REFUSED =
	"Could not go to the session. A dialog or a menu is open in the main window.";

beforeEach(() => {
	backend.reset();
	backend.folders = { [MAIN_A]: A, [MAIN]: B };
	backend.worktrees = {
		[A]: [worktree(MAIN_A, true)],
		[B]: [worktree(MAIN, true), worktree(LINKED, false)],
	};
	backend.files = { [readme(MAIN_A)]: { content: "saved", mtimeMs: 1 } };
	backend.running.set(SUPERVISOR, {
		id: SUPERVISOR,
		workspaceId: B,
		worktreeId: LINKED,
	});
});

let openNewWorktree: () => void;
const none = () => {};

function useFileViewAndDialog(workspaces: UseActiveWorkspace) {
	const [open, setOpen] = useState(false);
	const [name, setName] = useState("typed");
	openNewWorktree = () => setOpen(true);
	return (
		<>
			{useFileView(workspaces)}
			<NewWorktreeDialog
				open={open}
				name={name}
				sessionTitle=""
				preview={null}
				loading={false}
				error={null}
				busy={false}
				branches={[]}
				baseBranch={null}
				onBaseBranchChange={none}
				baseLoading={false}
				baseWarning={null}
				onOpenChange={setOpen}
				onNameChange={setName}
				onSessionTitleChange={none}
				onConfirm={none}
			/>
		</>
	);
}

const toSupervisor = { supervisor: fromTerminal(SUPERVISOR) };
const toMainSession = { repoRoot: MAIN };
type Target = typeof toSupervisor | typeof toMainSession;

/** A is on the screen, B in the sidebar, and the board in its own window. */
const start = async (target: Target = toSupervisor) => {
	const saved = savedWithTerminals(B, MAIN, [MAIN, LINKED], MAIN);
	saved.snapshot.worktreeSessions[1].processSessions[0].terminalSessionId =
		SUPERVISOR;
	const app = renderApp(
		[loadedWorkspace(A, backend.worktrees[A]), dormantWorkspace(saved)],
		{ useAlso: useFileViewAndDialog },
	);
	const board = await app.openBoard(target, { detached: true });
	return { app, board };
};
type App = Awaited<ReturnType<typeof start>>["app"];

const openDialog = (app: App) => app.does(() => openNewWorktree());
const typeInA = async (app: App) => {
	await app.dispatch(A, { type: "session/openViewer", worktreeId: MAIN_A });
	await typeText(app, "typed");
};
const dialog = () => within(screen.getByRole("dialog"));
const expectDialog = () =>
	expect(dialog().getByLabelText("Name")).toHaveValue("typed");
const expectQuestion = () =>
	expect(dialog().getByText("Unsaved changes")).toBeInTheDocument();

const expectArrival = (app: App, target: Target = toSupervisor) => {
	const isTerminal = target === toSupervisor;
	expect(app.active()).toBe(B);
	expect(app.state(B)?.selectedWorktreeId).toBe(isTerminal ? LINKED : MAIN);
	expect(app.jumped).toEqual([
		...(isTerminal ? [`focus ${SUPERVISOR}`] : []),
		"close the board",
	]);
};
const expectRefusal = async (app: App, jump: () => Promise<unknown>) => {
	await changesNothing(app, jump);
	expect(app.failures).toEqual([REFUSED]);
	expect(app.jumped).toEqual([]);
};

describe.each([
	["a terminal", toSupervisor],
	["the main session", toMainSession],
])("a jump to %s", (_, target) => {
	it("is refused while a dialog is open, and arrives once it is closed", async () => {
		const { app, board } = await start(target);
		await openDialog(app);

		await expectRefusal(app, board.press);

		expect(board.main.done).toEqual(["raise main", "jump in main"]);
		expect(app.entry(B).workspaceState).toBeNull();
		expectDialog();
		expect(document.activeElement).toBe(dialog().getByLabelText("Name"));

		await press(app, "Cancel");
		await board.press();

		expectArrival(app, target);
		expect(app.failures).toEqual([REFUSED]);
	});

	it("is refused if the dialog opens while the workspace is loaded", async () => {
		const { app, board } = await start(target);
		backend.holds = ["open"];
		await board.press();
		expect(backend.held).toHaveLength(1);
		await openDialog(app);

		await expectRefusal(app, () => app.release());

		expectDialog();
	});

	it("is refused while its own question is open, and the first press goes on after the answer", async () => {
		const { app, board } = await start(target);
		await typeInA(app);
		await board.press();
		expectQuestion();
		expect(app.failures).toEqual([]);

		await expectRefusal(app, board.press);
		expectQuestion();
		expect(text()).toBe("typed");
		await press(app, "Discard");

		expectArrival(app, target);
		expect(app.failures).toEqual([REFUSED]);
	});
});

it("a dialog that opens while the terminals are looked up refuses the jump", async () => {
	const { app, board } = await start();
	await app.hydrate(B);
	backend.holds = ["list terminals"];
	await board.press();
	expect(backend.held).toHaveLength(1);
	await openDialog(app);

	await expectRefusal(app, () => app.release());

	expectDialog();
});

describe("the question of a jump", () => {
	it.each([
		["Discard", "saved"],
		["Save", "typed"],
	])("does not refuse it after %s", async (answer, content) => {
		const { app, board } = await start();
		await typeInA(app);
		await board.press();

		await press(app, answer);

		expectArrival(app);
		expect(app.failures).toEqual([]);
		expect(backend.files[readme(MAIN_A)].content).toBe(content);
	});

	it("leaves everything as it is after Cancel, with a refused press before", async () => {
		const { app, board } = await start();
		await typeInA(app);
		await board.press();

		await expectRefusal(app, async () => {
			await board.press();
			await press(app, "Cancel");
		});

		expect(text()).toBe("typed");
	});

	it("does not cover another dialog that opens while the text is saved", async () => {
		const { app, board } = await start();
		await typeInA(app);
		await board.press();
		backend.holds = ["save file"];
		await press(app, "Save");
		await openDialog(app);

		await expectRefusal(app, () => app.release());

		expectDialog();
	});
});

it("a refused press does not stop a row that is still opening its session", async () => {
	const { app, board } = await start(toMainSession);
	backend.holds = ["open"];
	await app.row(B, LINKED);
	await openDialog(app);
	await board.press();
	expect(app.failures).toEqual([REFUSED]);

	await app.release();

	expect(app.active()).toBe(B);
	expect(app.state(B)?.selectedWorktreeId).toBe(LINKED);
	expect(app.jumped).toEqual([]);
});
