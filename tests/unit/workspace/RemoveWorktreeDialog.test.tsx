import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { RemoveWorktreeDialog } from "../../../src/features/workspace/components/RemoveWorktreeDialog";

const preview = {
	worktreeId: "/repo/f",
	label: "f",
	branchName: "f",
	path: "/repo/f",
	isMain: false,
	isDirty: false,
};

it.each([
	["off until it is known what will be removed", null, false],
	["on from then on", preview, true],
])("the button that removes a worktree is %s", (_, known, isOn) => {
	render(
		<RemoveWorktreeDialog
			open
			preview={known}
			runningProcessLabels={[]}
			error={null}
			busy={false}
			confirmedDirty={false}
			onOpenChange={() => {}}
			onConfirm={() => {}}
			onConfirmedDirtyChange={() => {}}
		/>,
	);

	const button = screen.getByRole("button", { name: "Remove worktree" });
	expect(button.hasAttribute("disabled")).toBe(!isOn);
});
