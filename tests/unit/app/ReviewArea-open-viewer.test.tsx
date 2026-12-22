import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";

const { order } = vi.hoisted(() => ({ order: [] as string[] }));

const comment = {
	id: "c1",
	worktreeId: "wt1",
	filePath: "src/a.ts",
	source: "working-tree",
	commitSha: null,
	status: "open",
	startLine: 1,
	endLine: 1,
	body: "x",
};

vi.mock("../../../src/features/review/components/CommentMinimap", () => ({
	CommentMinimap: (props: { onJump: (c: unknown) => void }) => (
		<button onClick={() => props.onJump(comment)}>minimap jump</button>
	),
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
vi.mock("../../../src/app/hooks/use-settings", () => ({
	useSettings: () => ({
		settings: { companionViewer: { railPinned: false, railWidth: 320 } },
		update: vi.fn(),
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

import { ReviewArea } from "../../../src/app/components/ReviewArea";

describe("ReviewArea comment jump", () => {
	it("opens the viewer before the selection dispatch", () => {
		const onOpenViewer = vi.fn(() => order.push("open"));
		const dispatch = vi.fn(() => order.push("dispatch"));
		render(
			<ReviewArea
				{...({
					activeWorktree: { id: "wt1", path: "/repo" },
					activeSession: {
						id: "s1",
						reviewMode: "changes",
						selectedChangedFilePath: "src/a.ts",
					},
					activeWorkspaceId: "r1",
					workspaceState: {},
					changes: [],
					openCommentCounts: {},
					commitHistoryState: { data: null },
					commitDetailState: { data: null },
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
					onOpenViewer,
				} as unknown as React.ComponentProps<typeof ReviewArea>)}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "minimap jump" }));
		expect(order[0]).toBe("open");
		expect(order).toContain("dispatch");
		expect(order.indexOf("open")).toBeLessThan(order.indexOf("dispatch"));
	});
});
