import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";

const hoisted = vi.hoisted(() => ({
	gate: vi.fn(),
	update: vi.fn(),
	railPinned: false,
}));

vi.mock("../../../src/app/hooks/use-settings", () => ({
	useSettings: () => ({
		settings: {
			companionViewer: {
				railPinned: hoisted.railPinned,
				railWidth: 320,
				splitRatio: 0.5,
			},
		},
		update: hoisted.update,
	}),
}));
vi.mock("../../../src/features/review/components/CommentMinimap", () => ({
	CommentMinimap: () => null,
}));
vi.mock("../../../src/features/review/components/ReviewRail", () => ({
	ReviewRail: () => <section className="shell-review-rail" />,
}));
vi.mock("../../../src/features/review/components/DiffViewerPane", () => ({
	DiffViewerPane: (props: { sideBySide: boolean }) => (
		<div data-testid="pane" data-side-by-side={String(props.sideBySide)} />
	),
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
	useKeyboardShortcut: () => {},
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

type Overrides = {
	session?: Record<string, unknown>;
	presentation?: "split" | "full" | "forced-full";
	railPeek?: boolean;
	dispatch?: ReturnType<typeof vi.fn>;
	onSetFull?: ReturnType<typeof vi.fn>;
	onEndRailPeek?: ReturnType<typeof vi.fn>;
};

function buildProps(over: Overrides = {}) {
	return {
		activeWorktree: { id: "wt1", path: "/repo" },
		activeSession: {
			id: "s1",
			reviewMode: "changes",
			selectedChangedFilePath: "a.ts",
			...over.session,
		},
		activeWorkspaceId: "r1",
		workspaceState: {},
		changes: [
			{ path: "a.ts", status: "M" },
			{ path: "b.ts", status: "A" },
		],
		openCommentCounts: {},
		commitHistoryState: { data: { mergeTargetRef: null, entries: [] } },
		commitDetailState: { data: null },
		diffState: { data: null },
		remoteStatus: null,
		selectedCommitOpenCommentCount: 0,
		reviewState: { comments: [] },
		reviewRailWidth: 320,
		handleReviewRailResizeStart: () => {},
		onOpenInstall: () => {},
		dispatch: over.dispatch ?? vi.fn(),
		bumpRefreshKey: () => {},
		setAddingDraft: () => {},
		updateAddingDraftBody: () => {},
		pendingCommentJump: 0,
		onConsumePendingCommentJump: () => {},
		onOpenViewer: () => {},
		presentation: over.presentation ?? "split",
		onToggleFull: () => {},
		onSetFull: over.onSetFull ?? vi.fn(),
		onOpenFilesOverlay: () => {},
		onRefresh: () => {},
		onCloseReview: () => {},
		railPeek: over.railPeek ?? false,
		onEndRailPeek: over.onEndRailPeek ?? vi.fn(),
	} as unknown as React.ComponentProps<typeof ReviewArea>;
}

function mount(over: Overrides = {}) {
	return render(<ReviewArea {...buildProps(over)} />);
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
	hoisted.gate.mockReset();
	hoisted.gate.mockResolvedValue("proceed");
	hoisted.update.mockReset();
	hoisted.railPinned = false;
});

describe("ReviewArea rail pinned", () => {
	it("renders no rail and no rail column when unpinned", () => {
		const { container } = mount({ session: { reviewMode: "files" } });
		expect(container.querySelector(".shell-review-rail")).toBeNull();
		expect(
			container.querySelector('[data-testid="review-rail-resize-handle"]'),
		).toBeNull();
		expect(screen.getByTestId("review-grid").style.gridTemplateColumns).toBe(
			"minmax(0, 1fr)",
		);
	});

	it("the Tree toggle pins the rail", () => {
		mount();
		fireEvent.click(screen.getByTestId("viewer-rail-toggle"));
		expect(hoisted.update).toHaveBeenCalledWith({
			companionViewer: { railPinned: true },
		});
	});

	it("renders the rail and its column when pinned, and the toggle unpins", () => {
		hoisted.railPinned = true;
		const { container } = mount({
			session: { reviewMode: "files" },
			presentation: "full",
		});
		expect(container.querySelector(".shell-review-rail")).not.toBeNull();
		expect(screen.getByTestId("review-grid").style.gridTemplateColumns).toBe(
			"minmax(0, 320px) 8px minmax(0, 1fr)",
		);
		fireEvent.click(screen.getByTestId("viewer-rail-toggle"));
		expect(hoisted.update).toHaveBeenCalledWith({
			companionViewer: { railPinned: false },
		});
	});

	it("in a split the rail takes at most a share of the viewer, leaving room for the file", () => {
		hoisted.railPinned = true;
		mount({ session: { reviewMode: "files" }, presentation: "split" });
		const grid = screen.getByTestId("review-grid");
		expect(grid.style.gridTemplateColumns).toBe(
			"minmax(0, var(--review-rail-cap)) 8px minmax(0, 1fr)",
		);
		expect(grid.style.getPropertyValue("--review-rail-cap")).toBe(
			"min(320px, 40%)",
		);
	});

	it("a peeked rail shows without pinning, and the toggle only ends the peek", () => {
		const onEndRailPeek = vi.fn();
		const { container } = mount({
			session: { reviewMode: "files" },
			railPeek: true,
			onEndRailPeek,
		});
		expect(container.querySelector(".shell-review-rail")).not.toBeNull();
		expect(screen.getByTestId("viewer-rail-toggle")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		fireEvent.click(screen.getByTestId("viewer-rail-toggle"));
		expect(onEndRailPeek).toHaveBeenCalled();
		expect(hoisted.update).not.toHaveBeenCalled();
	});

	it("ends the peek when the mode leaves Files", () => {
		const onEndRailPeek = vi.fn();
		mount({ railPeek: true, onEndRailPeek });
		expect(onEndRailPeek).toHaveBeenCalled();
	});
});

describe("ViewerHeader mode change is gated", () => {
	it("dispatches nothing when the gate cancels", async () => {
		hoisted.gate.mockResolvedValue("cancel");
		const dispatch = vi.fn();
		mount({ dispatch });
		fireEvent.click(screen.getByTestId("viewer-mode-commits"));
		await flush();
		expect(dispatch).not.toHaveBeenCalled();
	});

	it("dispatches setReviewMode once when the gate proceeds", async () => {
		const dispatch = vi.fn();
		mount({ dispatch });
		fireEvent.click(screen.getByTestId("viewer-mode-commits"));
		await flush();
		expect(dispatch).toHaveBeenCalledTimes(1);
		expect(dispatch).toHaveBeenCalledWith({
			type: "session/setReviewMode",
			worktreeId: "wt1",
			reviewMode: "commits",
		});
	});
});

describe("ReviewArea header wiring", () => {
	const pickB = async () => {
		fireEvent.click(screen.getByTestId("viewer-subject"));
		const list = screen.getByTestId("viewer-subject-list");
		expect(within(list).getAllByRole("option")).toHaveLength(2);
		fireEvent.click(within(list).getByRole("option", { name: /b\.ts/ }));
		await flush();
	};

	it("the picker lists the changes and a cancelled gate dispatches nothing", async () => {
		hoisted.gate.mockResolvedValue("cancel");
		const dispatch = vi.fn();
		mount({ dispatch });
		await pickB();
		expect(dispatch).not.toHaveBeenCalled();
	});

	it("a proceeding gate selects the picked file", async () => {
		const dispatch = vi.fn();
		mount({ dispatch });
		await pickB();
		expect(dispatch).toHaveBeenCalledWith({
			type: "session/selectChangedFile",
			worktreeId: "wt1",
			relativePath: "b.ts",
		});
	});

	it("Side by side in split asks for Full", () => {
		const onSetFull = vi.fn();
		mount({ onSetFull });
		fireEvent.click(screen.getByTestId("viewer-diff-side"));
		expect(onSetFull).toHaveBeenCalledWith(true);
	});

	it("Side by side in forced Full does not touch the Full field and renders two panes", () => {
		const onSetFull = vi.fn();
		mount({ onSetFull, presentation: "forced-full" });
		expect(screen.getByTestId("pane")).toHaveAttribute(
			"data-side-by-side",
			"false",
		);
		fireEvent.click(screen.getByTestId("viewer-diff-side"));
		expect(onSetFull).not.toHaveBeenCalled();
		expect(screen.getByTestId("pane")).toHaveAttribute(
			"data-side-by-side",
			"true",
		);
	});

	it("Full alone keeps the diff unified", () => {
		mount({ presentation: "full" });
		expect(screen.getByTestId("pane")).toHaveAttribute(
			"data-side-by-side",
			"false",
		);
	});

	it("returning to split drops Side by side", () => {
		const { rerender } = mount({ presentation: "full" });
		fireEvent.click(screen.getByTestId("viewer-diff-side"));
		expect(screen.getByTestId("pane")).toHaveAttribute(
			"data-side-by-side",
			"true",
		);
		rerender(<ReviewArea {...buildProps({ presentation: "split" })} />);
		expect(screen.getByTestId("pane")).toHaveAttribute(
			"data-side-by-side",
			"false",
		);
		expect(screen.getByTestId("viewer-diff-unified")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
	});
});
