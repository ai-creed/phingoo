import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { WorkspaceAction } from "../../../src/features/workspace/logic/workspace-state";
import { act, render } from "@testing-library/react";
import { useEffect, type RefObject } from "react";
import type { editor as MonacoEditor } from "monaco-editor";
import { DiffViewerPane } from "../../../src/features/review/components/DiffViewerPane";
import { ToastProvider } from "../../../src/features/ui/toast/ToastProvider";
import { createDiffEditorRegistry } from "../../../src/features/review/logic/diff-editor-registry";
import type { Worktree } from "../../../shared/models/worktree";
import type { WorktreeSession } from "../../../shared/models/worktree-session";
import type { GitChange } from "../../../shared/models/git-change";
import type { InlineEditorHandle } from "../../../src/features/viewer/components/InlineEditor";

type FakeSide = { revealLineInCenter: ReturnType<typeof vi.fn> };
type FakeDiffEditor = {
	lineChanges:
		| { modifiedStartLineNumber: number; modifiedEndLineNumber: number }[]
		| null;
	updateListeners: Array<() => void>;
	modified: FakeSide;
	original: FakeSide;
};

const hoisted = vi.hoisted(() => ({
	editors: new Map<string, unknown>(),
}));

vi.mock("../../../src/features/review/components/InlineMountsBridge", () => ({
	InlineMountsBridge: () => null,
}));
vi.mock("../../../src/features/review/logic/comment-key-bindings", () => ({
	installCommentKeyBindings: () => ({}),
}));
vi.mock("../../../src/features/review/logic/diff-editor-decorations", () => ({
	installAddAffordances: () => () => {},
	scrollToLineRange: () => {},
}));
vi.mock("../../../src/features/review/logic/inline-comment-widgets", () => ({
	installSelectionPill: () => ({ dispose: () => {}, setSuppressed: () => {} }),
}));
vi.mock("../../../src/features/viewer/components/DiffViewer", () => ({
	DiffViewer: (props: {
		path: string;
		onMount?: (
			filePath: string,
			editor: MonacoEditor.IStandaloneDiffEditor,
		) => void;
	}) => {
		useEffect(() => {
			const fake = hoisted.editors.get(props.path) as FakeDiffEditor;
			props.onMount?.(props.path, {
				getLineChanges: () => fake.lineChanges,
				onDidUpdateDiff: (cb: () => void) => {
					fake.updateListeners.push(cb);
					return { dispose: () => {} };
				},
				getModifiedEditor: () => fake.modified,
				getOriginalEditor: () => fake.original,
				onDidDispose: () => {},
			} as unknown as MonacoEditor.IStandaloneDiffEditor);
			// eslint-disable-next-line react-hooks/exhaustive-deps
		}, []);
		return <div data-testid="diff-viewer-stub">{props.path}</div>;
	},
}));

const worktree: Worktree = {
	id: "w1",
	repositoryId: "r1",
	branchName: "main",
	path: "/tmp/w1",
	label: "w1",
	isMain: true,
};

function fakeEditor(
	lineChanges: FakeDiffEditor["lineChanges"],
): FakeDiffEditor {
	return {
		lineChanges,
		updateListeners: [],
		modified: { revealLineInCenter: vi.fn() },
		original: { revealLineInCenter: vi.fn() },
	};
}

function sessionFor(
	selected: string,
	reveal: { relativePath: string; line: number | null } | null,
	capturedAt = 1,
): WorktreeSession {
	return {
		reviewMode: "changes",
		selectedChangedFilePath: selected,
		selectedCommitSha: null,
		selectedCommitFilePath: null,
		pendingDiffReveal: reveal ? { ...reveal, capturedAt } : null,
	} as unknown as WorktreeSession;
}

type DiffLoad = { modifiedContent: string; requestedAt: number };

let registry = createDiffEditorRegistry();

function renderPane(
	session: WorktreeSession,
	path: string,
	dispatch: Mock<(action: WorkspaceAction) => void>,
	changes: GitChange[] = [{ path, status: "M" }],
	diff: DiffLoad = { modifiedContent: "y", requestedAt: 1 },
) {
	return render(pane(session, path, dispatch, changes, diff));
}

function pane(
	session: WorktreeSession,
	path: string,
	dispatch: Mock<(action: WorkspaceAction) => void>,
	changes: GitChange[],
	diff: DiffLoad,
) {
	return (
		<ToastProvider>
			<DiffViewerPane
				activeWorktree={worktree}
				activeSession={session}
				activeWorkspaceId={null}
				diffState={{
					data: {
						path,
						content: "",
						originalContent: "x",
						modifiedContent: diff.modifiedContent,
					},
					stale: false,
					message: null,
					requestedAt: diff.requestedAt,
				}}
				commitDetailState={{ data: null, stale: false, message: null }}
				changes={changes}
				sideBySide={false}
				onSearchFiles={vi.fn()}
				onClose={vi.fn()}
				reviewState={
					{ comments: [] } as unknown as Parameters<
						typeof DiffViewerPane
					>[0]["reviewState"]
				}
				registry={registry}
				resolvedTheme="light"
				hideAddressed={false}
				currentFilePath={path}
				addingDraft={null}
				setAddingDraft={vi.fn()}
				updateAddingDraftBody={vi.fn()}
				bumpRefreshKey={vi.fn()}
				dispatch={dispatch}
				inlineEditorRef={
					{ current: null } as RefObject<InlineEditorHandle | null>
				}
				focusedThreadId={null}
				onFocusedThreadChange={vi.fn()}
			/>
		</ToastProvider>
	);
}

const consumed = {
	type: "session/consumePendingDiffReveal",
	worktreeId: "w1",
};

describe("DiffViewerPane pendingDiffReveal", () => {
	beforeEach(() => {
		hoisted.editors.clear();
		registry = createDiffEditorRegistry();
	});

	it("waits for the diff to compute, then reveals the hunk once and consumes", () => {
		const editor = fakeEditor(null);
		hoisted.editors.set("a.ts", editor);
		const dispatch = vi.fn();
		renderPane(
			sessionFor("a.ts", { relativePath: "a.ts", line: 58 }),
			"a.ts",
			dispatch,
		);
		expect(editor.modified.revealLineInCenter).not.toHaveBeenCalled();
		expect(dispatch).not.toHaveBeenCalledWith(consumed);

		editor.lineChanges = [
			{ modifiedStartLineNumber: 10, modifiedEndLineNumber: 12 },
			{ modifiedStartLineNumber: 60, modifiedEndLineNumber: 61 },
		];
		act(() => editor.updateListeners.forEach((cb) => cb()));

		expect(editor.modified.revealLineInCenter).toHaveBeenCalledTimes(1);
		expect(editor.modified.revealLineInCenter).toHaveBeenCalledWith(60);
		expect(
			dispatch.mock.calls.filter(([a]) => a.type === consumed.type),
		).toHaveLength(1);
	});

	it("reveals at once when the diff has already computed at mount", () => {
		const editor = fakeEditor([
			{ modifiedStartLineNumber: 5, modifiedEndLineNumber: 6 },
		]);
		hoisted.editors.set("a.ts", editor);
		const dispatch = vi.fn();
		renderPane(
			sessionFor("a.ts", { relativePath: "a.ts", line: null }),
			"a.ts",
			dispatch,
		);
		expect(editor.modified.revealLineInCenter).toHaveBeenCalledWith(5);
		expect(dispatch).toHaveBeenCalledWith(consumed);
	});

	it("consumes without revealing when the diff has no hunks", () => {
		const editor = fakeEditor([]);
		hoisted.editors.set("a.ts", editor);
		const dispatch = vi.fn();
		renderPane(
			sessionFor("a.ts", { relativePath: "a.ts", line: 3 }),
			"a.ts",
			dispatch,
		);
		expect(editor.modified.revealLineInCenter).not.toHaveBeenCalled();
		expect(dispatch).toHaveBeenCalledWith(consumed);
	});

	it("reveals on the original editor for a deleted file", () => {
		const editor = fakeEditor([
			{ modifiedStartLineNumber: 0, modifiedEndLineNumber: 0 },
		]);
		hoisted.editors.set("gone.ts", editor);
		const dispatch = vi.fn();
		renderPane(
			sessionFor("gone.ts", { relativePath: "gone.ts", line: 9 }),
			"gone.ts",
			dispatch,
			[{ path: "gone.ts", status: "D" }],
		);
		expect(editor.original.revealLineInCenter).toHaveBeenCalledWith(1);
		expect(editor.modified.revealLineInCenter).not.toHaveBeenCalled();
		expect(dispatch).toHaveBeenCalledWith(consumed);
	});

	it("a reveal for another file is ignored", () => {
		const editor = fakeEditor([
			{ modifiedStartLineNumber: 5, modifiedEndLineNumber: 6 },
		]);
		hoisted.editors.set("b.ts", editor);
		const dispatch = vi.fn();
		renderPane(
			sessionFor("b.ts", { relativePath: "a.ts", line: 5 }),
			"b.ts",
			dispatch,
		);
		expect(editor.modified.revealLineInCenter).not.toHaveBeenCalled();
		expect(dispatch).not.toHaveBeenCalledWith(consumed);
	});

	describe("a re-click on the file Changes already shows", () => {
		const oldHunks = [
			{ modifiedStartLineNumber: 10, modifiedEndLineNumber: 12 },
		];
		const newHunks = [
			...oldHunks,
			{ modifiedStartLineNumber: 100, modifiedEndLineNumber: 101 },
		];
		const changes: GitChange[] = [{ path: "x.ts", status: "M" }];
		const reveal = { relativePath: "x.ts", line: 100 };
		const old: DiffLoad = { modifiedContent: "v1", requestedAt: 1 };

		it("waits for the diff loaded after the click and its recompute, then reveals the new hunk", () => {
			const editor = fakeEditor(oldHunks);
			hoisted.editors.set("x.ts", editor);
			const dispatch = vi.fn();
			const view = renderPane(
				sessionFor("x.ts", reveal, 5),
				"x.ts",
				dispatch,
				changes,
				old,
			);
			expect(editor.modified.revealLineInCenter).not.toHaveBeenCalled();
			expect(dispatch).not.toHaveBeenCalledWith(consumed);

			view.rerender(
				pane(sessionFor("x.ts", reveal, 5), "x.ts", dispatch, changes, {
					modifiedContent: "v2",
					requestedAt: 6,
				}),
			);
			expect(editor.modified.revealLineInCenter).not.toHaveBeenCalled();

			editor.lineChanges = newHunks;
			act(() => editor.updateListeners.forEach((cb) => cb()));
			expect(editor.modified.revealLineInCenter).toHaveBeenCalledTimes(1);
			expect(editor.modified.revealLineInCenter).toHaveBeenCalledWith(100);
			expect(
				dispatch.mock.calls.filter(([a]) => a.type === consumed.type),
			).toHaveLength(1);
		});

		it("reveals at once when the diff loaded after the click is unchanged", () => {
			const editor = fakeEditor(oldHunks);
			hoisted.editors.set("x.ts", editor);
			const dispatch = vi.fn();
			const view = renderPane(
				sessionFor("x.ts", { relativePath: "x.ts", line: 11 }, 5),
				"x.ts",
				dispatch,
				changes,
				old,
			);
			expect(editor.modified.revealLineInCenter).not.toHaveBeenCalled();
			view.rerender(
				pane(
					sessionFor("x.ts", { relativePath: "x.ts", line: 11 }, 5),
					"x.ts",
					dispatch,
					changes,
					{ modifiedContent: "v1", requestedAt: 6 },
				),
			);
			expect(editor.modified.revealLineInCenter).toHaveBeenCalledWith(10);
			expect(dispatch).toHaveBeenCalledWith(consumed);
		});
	});
});
