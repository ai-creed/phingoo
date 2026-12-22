import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

type DiffOptions = {
	renderSideBySide?: boolean;
	useInlineViewWhenSpaceIsLimited?: boolean;
};

vi.mock("@monaco-editor/react", () => ({
	DiffEditor: (props: { options?: DiffOptions }) => (
		<div
			data-testid="mock-diff-editor"
			data-side-by-side={String(props.options?.renderSideBySide)}
			data-inline-when-limited={String(
				props.options?.useInlineViewWhenSpaceIsLimited,
			)}
		/>
	),
}));

vi.mock("../../../src/lib/desktop-client", () => ({
	git: {
		readCommitFileDiff: vi.fn(
			async (_w: string, _t: string, _s: string, file: { path: string }) => ({
				path: file.path,
				oldPath: null,
				status: "M",
				originalContent: "a\n",
				modifiedContent: "b\n",
			}),
		),
	},
}));

import { DiffViewer } from "../../../src/features/viewer/components/DiffViewer";
import { CommitDiffStack } from "../../../src/features/git/components/CommitDiffStack";

const detail = {
	sha: "abc",
	shortSha: "abc",
	subject: "feature commit",
	files: [{ path: "src/index.ts", oldPath: null, status: "M" as const }],
};

function renderDiff(sideBySide: boolean) {
	return render(
		<DiffViewer
			path="src/index.ts"
			content=""
			originalContent="a\n"
			modifiedContent="b\n"
			resolvedTheme="dark"
			sideBySide={sideBySide}
		/>,
	);
}

describe("DiffViewer sideBySide options", () => {
	it("renders inline by default", () => {
		renderDiff(false);
		expect(screen.getByTestId("mock-diff-editor")).toHaveAttribute(
			"data-side-by-side",
			"false",
		);
	});

	it("renders two panes and never falls back to inline when side by side", () => {
		renderDiff(true);
		const editor = screen.getByTestId("mock-diff-editor");
		expect(editor).toHaveAttribute("data-side-by-side", "true");
		expect(editor).toHaveAttribute("data-inline-when-limited", "false");
	});
});

describe("CommitDiffStack sideBySide options", () => {
	function renderStack(sideBySide: boolean) {
		return render(
			<CommitDiffStack
				workspaceId="ws"
				worktreeId="wt"
				detail={detail}
				focusedPath="src/index.ts"
				resolvedTheme="dark"
				sideBySide={sideBySide}
			/>,
		);
	}

	it("renders inline by default", async () => {
		renderStack(false);
		expect(await screen.findByTestId("mock-diff-editor")).toHaveAttribute(
			"data-side-by-side",
			"false",
		);
	});

	it("renders two panes and never falls back to inline when side by side", async () => {
		renderStack(true);
		const editor = await screen.findByTestId("mock-diff-editor");
		expect(editor).toHaveAttribute("data-side-by-side", "true");
		expect(editor).toHaveAttribute("data-inline-when-limited", "false");
	});
});
