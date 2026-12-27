import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../src/lib/desktop-client", () => ({
	files: { read: vi.fn() },
	git: { readCommitFileDiff: vi.fn() },
}));

import { CommitList } from "../../../src/features/git/components/CommitList";
import { git } from "../../../src/lib/desktop-client";
import { runJump } from "../../../src/lib/last-jump";

const commit = { sha: "abc", shortSha: "abc", subject: "one" };
const file = { path: "R.md", oldPath: null, status: "M" } as const;

describe("the preview of a file of a commit", () => {
	it.each([
		["opens once the file is read", false, true, 1],
		["opens if the file cannot be read", false, false, 1],
		["does not open over what a jump has gone to", true, true, 0],
		["does not open there without its file", true, false, 0],
	])("%s", async (_, isJumping, isRead, dialogs) => {
		let end = () => {};
		vi.mocked(git.readCommitFileDiff).mockReturnValue(
			new Promise((resolve, reject) => {
				end = () =>
					isRead
						? resolve({ ...file, originalContent: "", modifiedContent: "# b" })
						: reject(new Error("no file"));
			}),
		);
		render(
			<CommitList
				workspaceId="w"
				worktreeId="wt"
				history={{
					mergeTargetRef: "origin/main",
					entries: [{ ...commit, isMergeTarget: false }],
				}}
				selectedCommitSha="abc"
				selectedCommitFilePath={null}
				activeDetail={{ ...commit, files: [file] }}
				onSelectCommit={() => {}}
				onSelectCommitFile={() => {}}
			/>,
		);
		fireEvent.contextMenu(screen.getByText("R.md"));
		fireEvent.click(await screen.findByRole("menuitem", { name: "Preview" }));
		if (isJumping) await runJump(async (arrive) => arrive({ end: () => {} }));

		await act(async () => end());

		expect(screen.queryAllByRole("dialog")).toHaveLength(dialogs);
	});
});
