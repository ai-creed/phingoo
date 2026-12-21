import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
	SubjectPicker,
	type SubjectPickerProps,
} from "../../../src/features/review/components/SubjectPicker";

const changes: Extract<SubjectPickerProps, { kind: "changes" }> = {
	kind: "changes",
	current: "src/b.ts",
	items: [
		{ path: "src/a.ts", status: "M", viewed: false },
		{ path: "src/b.ts", status: "A", viewed: true },
		{ path: "src/c.ts", status: "D", viewed: false },
	],
	onPick: vi.fn(),
};

const commits: Extract<SubjectPickerProps, { kind: "commits" }> = {
	kind: "commits",
	current: "bbb",
	items: [
		{ sha: "aaa", shortSha: "1a2b3c4", subject: "first commit" },
		{ sha: "bbb", shortSha: "5d6e7f8", subject: "second commit" },
	],
	onPick: vi.fn(),
};

describe("SubjectPicker", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("changes lists every file", async () => {
		const user = userEvent.setup();
		render(<SubjectPicker {...changes} />);
		await user.click(screen.getByTestId("viewer-subject"));
		const list = screen.getByTestId("viewer-subject-list");
		const options = within(list).getAllByRole("option");
		expect(options).toHaveLength(3);
		expect(options[0]).toHaveTextContent("M");
		expect(options[1]).toHaveTextContent("A");
		expect(options[2]).toHaveTextContent("D");
		expect(within(list).getAllByTestId("viewer-viewed-mark")).toHaveLength(1);
		expect(
			within(options[1]!).getByTestId("viewer-viewed-mark"),
		).toBeInTheDocument();
	});

	it("choosing a changed file calls onPick and closes the list", async () => {
		const user = userEvent.setup();
		const onPick = vi.fn();
		render(<SubjectPicker {...changes} onPick={onPick} />);
		await user.click(screen.getByTestId("viewer-subject"));
		await user.click(screen.getByRole("option", { name: /src\/c\.ts/ }));
		expect(onPick).toHaveBeenCalledWith("src/c.ts");
		expect(screen.queryByTestId("viewer-subject-list")).toBeNull();
	});

	it("commits shows short hash and subject", async () => {
		const user = userEvent.setup();
		const onPick = vi.fn();
		render(<SubjectPicker {...commits} onPick={onPick} />);
		await user.click(screen.getByTestId("viewer-subject"));
		const options = screen.getAllByRole("option");
		expect(options[0]).toHaveTextContent("1a2b3c4");
		expect(options[0]).toHaveTextContent("first commit");
		await user.click(options[0]!);
		expect(onPick).toHaveBeenCalledWith("aaa");
	});

	it("files opens overlay", async () => {
		const user = userEvent.setup();
		const onOpenOverlay = vi.fn();
		render(
			<SubjectPicker
				kind="files"
				current="src/a.ts"
				onOpenOverlay={onOpenOverlay}
			/>,
		);
		await user.click(screen.getByTestId("viewer-subject"));
		expect(onOpenOverlay).toHaveBeenCalledTimes(1);
		expect(screen.queryByTestId("viewer-subject-list")).toBeNull();
		expect(screen.queryByRole("listbox")).toBeNull();
	});

	it("scrolls current row into view", async () => {
		const scrollIntoView = vi.fn();
		Element.prototype.scrollIntoView = scrollIntoView;
		const user = userEvent.setup();
		render(<SubjectPicker {...changes} />);
		await user.click(screen.getByTestId("viewer-subject"));
		expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
		const current = screen
			.getAllByRole("option")
			.find((o) => o.hasAttribute("aria-current"));
		expect(current).toHaveTextContent("src/b.ts");
		expect(scrollIntoView.mock.contexts[0]).toBe(current);
	});

	it("keeps the caption outside the scrolling list", async () => {
		const user = userEvent.setup();
		render(<SubjectPicker {...changes} />);
		await user.click(screen.getByTestId("viewer-subject"));
		const caption = screen.getByTestId("viewer-subject-caption");
		expect(screen.getByTestId("viewer-subject-list")).not.toContainElement(
			caption,
		);
	});

	it("the label's text sits inside the clipping element", () => {
		const { rerender } = render(<SubjectPicker {...changes} />);
		const label = screen.getByTestId("viewer-subject");
		expect(label.querySelector("bdi")).toHaveTextContent("src/b.ts");
		rerender(<SubjectPicker {...commits} />);
		expect(screen.getByTestId("viewer-subject")).toHaveTextContent(
			"5d6e7f8 second commit",
		);
		expect(
			screen.getByTestId("viewer-subject").querySelector("bdi"),
		).toBeNull();
	});

	it("subject label truncation direction", () => {
		const { rerender } = render(<SubjectPicker {...changes} />);
		expect(screen.getByTestId("viewer-subject")).toHaveAttribute(
			"data-truncate",
			"start",
		);
		rerender(
			<SubjectPicker kind="files" current="a/b.ts" onOpenOverlay={() => {}} />,
		);
		expect(screen.getByTestId("viewer-subject")).toHaveAttribute(
			"data-truncate",
			"start",
		);
		rerender(<SubjectPicker {...commits} />);
		expect(screen.getByTestId("viewer-subject")).toHaveAttribute(
			"data-truncate",
			"end",
		);
	});
});
