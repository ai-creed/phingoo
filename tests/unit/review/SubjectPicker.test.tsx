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

	it("commits with no selected commit labels the picker with a placeholder", () => {
		render(<SubjectPicker {...commits} current={null} />);
		const button = screen.getByTestId("viewer-subject");
		expect(button).toHaveTextContent("Select a commit");
		expect(button).toHaveAttribute("data-placeholder", "true");
	});

	it("a selected commit is not a placeholder", () => {
		render(<SubjectPicker {...commits} />);
		expect(screen.getByTestId("viewer-subject")).not.toHaveAttribute(
			"data-placeholder",
		);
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

	it("returns focus to the picker button after a pick", async () => {
		const user = userEvent.setup();
		render(<SubjectPicker {...changes} onPick={vi.fn()} />);
		const button = screen.getByTestId("viewer-subject");
		await user.click(button);
		await user.click(screen.getByRole("option", { name: /src\/c\.ts/ }));
		expect(screen.queryByTestId("viewer-subject-list")).toBeNull();
		expect(document.activeElement).toBe(button);
	});

	it("returns focus to the picker button after a keyboard pick", async () => {
		const user = userEvent.setup();
		render(<SubjectPicker {...commits} onPick={vi.fn()} />);
		const button = screen.getByTestId("viewer-subject");
		await user.click(button);
		screen.getAllByRole("option")[0]!.focus();
		await user.keyboard("{Enter}");
		expect(document.activeElement).toBe(button);
	});

	it("returns focus to the picker button after Esc from a row", async () => {
		const user = userEvent.setup();
		render(<SubjectPicker {...changes} />);
		const button = screen.getByTestId("viewer-subject");
		await user.click(button);
		screen.getAllByRole("option")[0]!.focus();
		await user.keyboard("{Escape}");
		expect(screen.queryByTestId("viewer-subject-list")).toBeNull();
		expect(document.activeElement).toBe(button);
	});

	it("keeps focus inside the viewer after an outside click that lands in it", async () => {
		const user = userEvent.setup();
		render(
			<div data-testid="viewer" tabIndex={-1}>
				<SubjectPicker {...changes} />
				<p data-testid="body-text">diff body</p>
			</div>,
		);
		await user.click(screen.getByTestId("viewer-subject"));
		await user.click(screen.getByTestId("body-text"));
		expect(screen.queryByTestId("viewer-subject-list")).toBeNull();
		expect(screen.getByTestId("viewer")).toContainElement(
			document.activeElement as HTMLElement,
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
