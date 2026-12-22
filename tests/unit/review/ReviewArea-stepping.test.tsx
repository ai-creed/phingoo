import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render } from "@testing-library/react";

const hoisted = vi.hoisted(() => ({
	handlers: {} as Record<string, (e: KeyboardEvent) => void>,
	gate: vi.fn(),
}));

vi.mock("../../../src/app/hooks/use-settings", () => ({
	useSettings: () => ({
		settings: { companionViewer: { railPinned: false, railWidth: 320 } },
		update: vi.fn(),
	}),
}));
vi.mock("../../../src/features/review/components/CommentMinimap", () => ({
	CommentMinimap: () => null,
}));
vi.mock("../../../src/features/review/components/ReviewRail", () => ({
	ReviewRail: () => null,
}));
vi.mock("../../../src/features/review/components/DiffViewerPane", () => ({
	DiffViewerPane: () => null,
}));
vi.mock("../../../src/features/review/components/ReviewProgressHeader", () => ({
	ReviewProgressHeader: () => null,
}));
vi.mock("../../../src/features/review/hooks/use-reviewed-files", () => ({
	useReviewedFiles: () => ({
		recordHash: () => {},
		reviewedPaths: () => [],
		progress: () => ({ reviewed: 0, total: 0 }),
	}),
}));
vi.mock("../../../src/features/ui/toast/use-toast", () => ({
	useToast: () => ({ show: () => {} }),
}));
vi.mock("../../../src/app/hooks/use-keyboard-shortcut", () => ({
	useKeyboardShortcut: (
		id: string,
		_platform: unknown,
		handler: (e: KeyboardEvent) => void,
	) => {
		hoisted.handlers[id] = handler;
	},
}));
vi.mock(
	"../../../src/features/command-palette/hooks/use-command-registry",
	() => ({ useRegisterCommands: () => {} }),
);
vi.mock("../../../src/features/viewer/inline-editor-registry", () => ({
	runInlineEditorDirtyGate: hoisted.gate,
	hasInlineEditorsRegistered: () => true,
}));

import { ReviewArea } from "../../../src/app/components/ReviewArea";

const commits = {
	data: {
		mergeTargetRef: null,
		entries: ["c3", "c2", "c1"].map((sha) => ({
			sha,
			shortSha: sha,
			subject: sha,
			isMergeTarget: false,
		})),
	},
};

function mount(
	session: Record<string, unknown>,
	dispatch: ReturnType<typeof vi.fn>,
) {
	return render(
		<ReviewArea
			{...({
				activeWorktree: { id: "wt1", path: "/repo" },
				activeSession: { id: "s1", ...session },
				activeWorkspaceId: "r1",
				workspaceState: {},
				changes: [{ path: "a" }, { path: "b" }, { path: "c" }],
				openCommentCounts: {},
				commitHistoryState: commits,
				commitDetailState: {
					data: {
						sha: "c2",
						files: [{ path: "x" }, { path: "y" }],
					},
				},
				diffState: { data: null },
				remoteStatus: null,
				selectedCommitOpenCommentCount: 0,
				reviewState: { comments: [] },
				handleReviewRailResizeStart: () => {},
				onOpenInstall: () => {},
				dispatch,
				bumpRefreshKey: () => {},
				setAddingDraft: () => {},
				updateAddingDraftBody: () => {},
				pendingCommentJump: 0,
				onConsumePendingCommentJump: () => {},
				onOpenViewer: () => {},
				presentation: "split",
				onToggleFull: () => {},
				onSetFull: () => {},
				onOpenFilesOverlay: () => {},
				onRefresh: () => {},
				onCloseReview: () => {},
				railPeek: false,
				onEndRailPeek: () => {},
			} as unknown as React.ComponentProps<typeof ReviewArea>)}
		/>,
	);
}

function keyEvent() {
	return { preventDefault: vi.fn() } as unknown as KeyboardEvent;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
	hoisted.gate.mockReset();
	hoisted.gate.mockResolvedValue("proceed");
});

describe("ReviewArea stepping", () => {
	it("commits shortcut steps commits", async () => {
		const dispatch = vi.fn();
		mount(
			{
				reviewMode: "commits",
				selectedCommitSha: "c2",
				selectedCommitFilePath: "x",
			},
			dispatch,
		);
		const next = keyEvent();
		hoisted.handlers["review.fileNext"](next);
		await flush();
		expect(dispatch).toHaveBeenCalledWith({
			type: "session/selectCommit",
			worktreeId: "wt1",
			sha: "c1",
		});
		expect(next.preventDefault).toHaveBeenCalled();

		dispatch.mockClear();
		hoisted.handlers["review.filePrev"](keyEvent());
		await flush();
		expect(dispatch).toHaveBeenCalledWith({
			type: "session/selectCommit",
			worktreeId: "wt1",
			sha: "c3",
		});
		expect(dispatch).not.toHaveBeenCalledWith(
			expect.objectContaining({ type: "session/selectCommitFile" }),
		);
	});

	it("commits shortcut does nothing past the oldest commit", async () => {
		const dispatch = vi.fn();
		mount(
			{
				reviewMode: "commits",
				selectedCommitSha: "c1",
				selectedCommitFilePath: "x",
			},
			dispatch,
		);
		const e = keyEvent();
		hoisted.handlers["review.fileNext"](e);
		await flush();
		expect(dispatch).not.toHaveBeenCalled();
		expect(e.preventDefault).not.toHaveBeenCalled();
	});

	it("with no commit selected, next selects the newest and previous stays disabled", async () => {
		const dispatch = vi.fn();
		const { getByTestId } = mount(
			{ reviewMode: "commits", selectedCommitSha: null },
			dispatch,
		);
		expect(getByTestId("viewer-step-prev")).toBeDisabled();
		expect(getByTestId("viewer-step-next")).toBeEnabled();

		const prev = keyEvent();
		hoisted.handlers["review.filePrev"](prev);
		await flush();
		expect(dispatch).not.toHaveBeenCalled();
		expect(prev.preventDefault).not.toHaveBeenCalled();

		const next = keyEvent();
		hoisted.handlers["review.fileNext"](next);
		await flush();
		expect(dispatch).toHaveBeenCalledWith({
			type: "session/selectCommit",
			worktreeId: "wt1",
			sha: "c3",
		});
		expect(next.preventDefault).toHaveBeenCalled();

		dispatch.mockClear();
		fireEvent.click(getByTestId("viewer-step-next"));
		await flush();
		expect(dispatch).toHaveBeenCalledWith({
			type: "session/selectCommit",
			worktreeId: "wt1",
			sha: "c3",
		});
	});

	it("entering Commits with no commit selected selects nothing by itself", async () => {
		const dispatch = vi.fn();
		mount({ reviewMode: "commits", selectedCommitSha: null }, dispatch);
		await flush();
		expect(dispatch).not.toHaveBeenCalledWith(
			expect.objectContaining({ type: "session/selectCommit" }),
		);
	});

	it("changes shortcut wraps through the changed files", async () => {
		const dispatch = vi.fn();
		mount({ reviewMode: "changes", selectedChangedFilePath: "c" }, dispatch);
		hoisted.handlers["review.fileNext"](keyEvent());
		await flush();
		expect(dispatch).toHaveBeenCalledWith({
			type: "session/selectChangedFile",
			worktreeId: "wt1",
			relativePath: "a",
		});
	});

	it("files mode shortcut does nothing", async () => {
		const dispatch = vi.fn();
		mount({ reviewMode: "files" }, dispatch);
		const e = keyEvent();
		hoisted.handlers["review.fileNext"](e);
		await flush();
		expect(dispatch).not.toHaveBeenCalled();
		expect(e.preventDefault).not.toHaveBeenCalled();
	});
});

describe("ReviewArea gated changes", () => {
	it("dispatches nothing when the gate cancels", async () => {
		hoisted.gate.mockResolvedValue("cancel");
		const dispatch = vi.fn();
		const { getByTestId } = mount(
			{ reviewMode: "changes", selectedChangedFilePath: "a" },
			dispatch,
		);
		fireEvent.click(getByTestId("viewer-mode-commits"));
		hoisted.handlers["review.fileNext"](keyEvent());
		await flush();
		expect(dispatch).not.toHaveBeenCalled();

		const commitsDispatch = vi.fn();
		mount({ reviewMode: "commits", selectedCommitSha: "c2" }, commitsDispatch);
		hoisted.handlers["review.fileNext"](keyEvent());
		await flush();
		expect(commitsDispatch).not.toHaveBeenCalled();
	});

	it("dispatches once per change when the gate proceeds", async () => {
		const dispatch = vi.fn();
		const { getByTestId } = mount(
			{ reviewMode: "changes", selectedChangedFilePath: "a" },
			dispatch,
		);
		fireEvent.click(getByTestId("viewer-mode-commits"));
		await flush();
		expect(dispatch).toHaveBeenCalledTimes(1);
		expect(dispatch).toHaveBeenCalledWith({
			type: "session/setReviewMode",
			worktreeId: "wt1",
			reviewMode: "commits",
		});

		dispatch.mockClear();
		hoisted.handlers["review.fileNext"](keyEvent());
		await flush();
		expect(dispatch).toHaveBeenCalledTimes(1);

		const commitsDispatch = vi.fn();
		mount({ reviewMode: "commits", selectedCommitSha: "c2" }, commitsDispatch);
		hoisted.handlers["review.fileNext"](keyEvent());
		await flush();
		expect(commitsDispatch).toHaveBeenCalledTimes(1);
	});
});
