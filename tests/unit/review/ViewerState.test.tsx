import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ViewerState } from "../../../src/features/review/components/ViewerState";

describe("ViewerState copy", () => {
	it("renders the title, every line and every action", () => {
		const onSearch = vi.fn();
		const onClose = vi.fn();
		render(
			<ViewerState
				title="File not found"
				lines={["src/a.ts", "It is not in this worktree."]}
				actions={[
					{ label: "Search files ⌘P", onClick: onSearch },
					{ label: "Close", onClick: onClose },
				]}
			/>,
		);
		const root = screen.getByTestId("viewer-state");
		expect(root).toHaveTextContent("File not found");
		expect(root).toHaveTextContent("src/a.ts");
		expect(root).toHaveTextContent("It is not in this worktree.");
		fireEvent.click(screen.getByRole("button", { name: "Search files ⌘P" }));
		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		expect(onSearch).toHaveBeenCalledTimes(1);
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("marks the title for the error tone only", () => {
		const { rerender } = render(<ViewerState title="Plain" lines={[]} />);
		expect(screen.getByText("Plain")).not.toHaveAttribute("data-tone");
		rerender(<ViewerState tone="error" title="Broken" lines={[]} />);
		expect(screen.getByText("Broken")).toHaveAttribute("data-tone", "error");
	});

	it("renders no buttons without actions", () => {
		render(<ViewerState title="Loading a.ts…" lines={["Reading"]} />);
		expect(screen.queryByRole("button")).toBeNull();
	});
});
