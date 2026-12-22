import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
	ViewerHeader,
	type ViewerHeaderProps,
} from "../../../src/features/review/components/ViewerHeader";
import type { SubjectPickerProps } from "../../../src/features/review/components/SubjectPicker";

function makeProps(over: Partial<ViewerHeaderProps> = {}): ViewerHeaderProps {
	return {
		mode: "changes",
		changedCount: 5,
		viewed: { reviewed: 1, total: 5 },
		railPinned: false,
		presentation: "split",
		diffLayout: "unified",
		subject: {
			kind: "changes",
			current: "src/a.ts",
			items: [{ path: "src/a.ts", status: "M", viewed: false }],
			onPick: vi.fn(),
		},
		step: { position: 2, total: 5, canPrev: true, canNext: true },
		fileViewed: false,
		canEdit: false,
		onMode: vi.fn(),
		onToggleRail: vi.fn(),
		onToggleFull: vi.fn(),
		onClose: vi.fn(),
		onRefresh: vi.fn(),
		onStep: vi.fn(),
		onDiffLayout: vi.fn(),
		onToggleViewed: vi.fn(),
		onEdit: vi.fn(),
		...over,
	};
}

const filesSubject: SubjectPickerProps = {
	kind: "files",
	current: "src/a.ts",
	onOpenOverlay: vi.fn(),
};

const commitsSubject: SubjectPickerProps = {
	kind: "commits",
	current: "aaa",
	items: [{ sha: "aaa", shortSha: "1a2b3c4", subject: "first" }],
	onPick: vi.fn(),
};

describe("ViewerHeader", () => {
	it("row 1: tabs, count, viewed, rail toggle and actions", async () => {
		const user = userEvent.setup();
		const props = makeProps();
		render(<ViewerHeader {...props} />);
		const tabs = screen.getAllByRole("tab");
		expect(tabs).toHaveLength(3);
		expect(
			tabs.filter((t) => t.getAttribute("aria-selected") === "true"),
		).toEqual([screen.getByTestId("viewer-mode-changes")]);
		expect(screen.getByTestId("viewer-mode-changes")).toHaveTextContent(
			"Changes 5",
		);
		expect(
			screen.getByTestId("viewer-mode-changes").querySelector(".app-nf"),
		).toHaveAttribute("data-nf", "");
		expect(
			screen.getByTestId("viewer-mode-commits").querySelector(".app-nf"),
		).toHaveAttribute("data-nf", "");
		const progress = screen.getByTestId("viewer-progress");
		expect(progress).toHaveTextContent("1/5 viewed");
		expect(progress).toHaveAttribute("title", "1/5 viewed");
		expect(screen.getByTestId("viewer-rail-toggle")).toHaveTextContent("Tree");

		await user.click(screen.getByTestId("viewer-mode-files"));
		expect(props.onMode).toHaveBeenCalledWith("files");
		await user.click(screen.getByTestId("viewer-rail-toggle"));
		expect(props.onToggleRail).toHaveBeenCalledTimes(1);
		await user.click(screen.getByTestId("viewer-refresh"));
		expect(props.onRefresh).toHaveBeenCalledTimes(1);
		await user.click(screen.getByRole("button", { name: /full/i }));
		expect(props.onToggleFull).toHaveBeenCalledTimes(1);
		await user.click(screen.getByRole("button", { name: "Close viewer" }));
		expect(props.onClose).toHaveBeenCalledTimes(1);
	});

	it("arrow keys move between the mode tabs and select the one they land on", async () => {
		const user = userEvent.setup();
		const props = makeProps({ mode: "files" });
		render(<ViewerHeader {...props} />);
		screen.getByTestId("viewer-mode-files").focus();
		await user.keyboard("{ArrowRight}");
		expect(props.onMode).toHaveBeenLastCalledWith("changes");
		expect(screen.getByTestId("viewer-mode-changes")).toHaveFocus();
		await user.keyboard("{ArrowRight}{ArrowRight}");
		expect(props.onMode).toHaveBeenLastCalledWith("files");
		await user.keyboard("{ArrowLeft}");
		expect(props.onMode).toHaveBeenLastCalledWith("commits");
	});

	it("row 1: no viewed count outside Changes, and the toggle reads List in Commits", () => {
		const { rerender } = render(
			<ViewerHeader
				{...makeProps({ mode: "files", subject: filesSubject, step: null })}
			/>,
		);
		expect(screen.queryByText(/viewed/)).toBeNull();
		expect(screen.getByTestId("viewer-rail-toggle")).toHaveTextContent("Tree");
		rerender(
			<ViewerHeader
				{...makeProps({ mode: "commits", subject: commitsSubject })}
			/>,
		);
		expect(screen.queryByText(/viewed/)).toBeNull();
		expect(screen.getByTestId("viewer-rail-toggle")).toHaveTextContent("List");
	});

	it("the rail toggle reflects whether the rail is pinned", () => {
		const { rerender } = render(<ViewerHeader {...makeProps()} />);
		expect(screen.getByTestId("viewer-rail-toggle")).toHaveAttribute(
			"aria-pressed",
			"false",
		);
		rerender(<ViewerHeader {...makeProps({ railPinned: true })} />);
		expect(screen.getByTestId("viewer-rail-toggle")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
	});

	it("the Full toggle is disabled in forced-full", () => {
		render(<ViewerHeader {...makeProps({ presentation: "forced-full" })} />);
		expect(screen.getByRole("button", { name: /full/i })).toBeDisabled();
	});

	it("row 2 per mode: Changes", async () => {
		const user = userEvent.setup();
		const props = makeProps();
		render(<ViewerHeader {...props} />);
		expect(screen.getByTestId("viewer-step-prev")).toBeInTheDocument();
		expect(screen.getByTestId("viewer-step-next")).toBeInTheDocument();
		expect(screen.getByTestId("viewer-step-counter")).toHaveTextContent("2/5");
		expect(screen.getByTestId("viewer-diff-unified")).toBeInTheDocument();
		expect(
			screen.getByTestId("viewer-diff-unified").querySelector(".app-nf"),
		).toHaveAttribute("data-nf", "");
		expect(screen.getByTestId("viewer-diff-side")).toHaveTextContent(
			"Side by side",
		);
		expect(
			screen.getByRole("button", { name: /viewed$/i }),
		).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /edit/i })).toBeNull();

		await user.click(screen.getByTestId("viewer-diff-side"));
		expect(props.onDiffLayout).toHaveBeenCalledWith("side-by-side");
		await user.click(screen.getByRole("button", { name: /mark viewed/i }));
		expect(props.onToggleViewed).toHaveBeenCalledTimes(1);
		await user.click(screen.getByTestId("viewer-step-prev"));
		expect(props.onStep).toHaveBeenLastCalledWith(-1);
		await user.click(screen.getByTestId("viewer-step-next"));
		expect(props.onStep).toHaveBeenLastCalledWith(1);
	});

	it("row 2 per mode: the diff layout reflects the current choice", () => {
		render(<ViewerHeader {...makeProps({ diffLayout: "side-by-side" })} />);
		expect(screen.getByTestId("viewer-diff-side")).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		expect(screen.getByTestId("viewer-diff-unified")).toHaveAttribute(
			"aria-pressed",
			"false",
		);
	});

	it("row 2 per mode: Viewed reads Viewed once the file is viewed", () => {
		render(<ViewerHeader {...makeProps({ fileViewed: true })} />);
		const button = screen.getByRole("button", { name: /viewed$/i });
		expect(button).toHaveAttribute("aria-pressed", "true");
		expect(button).not.toHaveTextContent("Mark");
		expect(button).toBeEnabled();
	});

	it("disables Mark viewed while the file content has not loaded", () => {
		render(
			<ViewerHeader
				{...makeProps({ fileViewed: false, canToggleViewed: false })}
			/>,
		);
		expect(screen.getByRole("button", { name: /Mark viewed/ })).toBeDisabled();
	});

	it("row 2 per mode: Changes without a file hides Viewed", () => {
		render(<ViewerHeader {...makeProps({ fileViewed: null })} />);
		expect(screen.queryByRole("button", { name: /viewed/i })).toBeNull();
	});

	it("row 2 per mode: Commits", () => {
		render(
			<ViewerHeader
				{...makeProps({ mode: "commits", subject: commitsSubject })}
			/>,
		);
		expect(screen.getByTestId("viewer-step-prev")).toBeInTheDocument();
		expect(screen.getByTestId("viewer-step-next")).toBeInTheDocument();
		expect(screen.getByTestId("viewer-step-counter")).toBeInTheDocument();
		expect(screen.queryByTestId("viewer-diff-unified")).toBeNull();
		expect(screen.queryByTestId("viewer-diff-side")).toBeNull();
		expect(screen.queryByRole("button", { name: /viewed/i })).toBeNull();
		expect(screen.queryByRole("button", { name: /edit/i })).toBeNull();
	});

	it("row 2 per mode: Files with no step has no buttons or counter and has Edit", async () => {
		const user = userEvent.setup();
		const props = makeProps({
			mode: "files",
			subject: filesSubject,
			step: null,
			fileViewed: null,
			canEdit: true,
		});
		render(<ViewerHeader {...props} />);
		expect(screen.queryByTestId("viewer-step-prev")).toBeNull();
		expect(screen.queryByTestId("viewer-step-next")).toBeNull();
		expect(screen.queryByTestId("viewer-step-counter")).toBeNull();
		expect(screen.queryByTestId("viewer-diff-side")).toBeNull();
		const edit = screen.getByRole("button", { name: /edit/i });
		// "Edit source" belongs to the file viewer's own toggle.
		expect(edit).not.toHaveAttribute("aria-label");
		expect(edit).toHaveTextContent(/^\S*\s*Edit$/);
		await user.click(edit);
		expect(props.onEdit).toHaveBeenCalledTimes(1);
	});

	it("Files hides Edit when the file cannot be edited", () => {
		render(
			<ViewerHeader
				{...makeProps({
					mode: "files",
					subject: filesSubject,
					step: null,
					fileViewed: null,
					canEdit: false,
				})}
			/>,
		);
		expect(screen.queryByRole("button", { name: /edit/i })).toBeNull();
	});

	it("prev and next are disabled from canPrev and canNext", () => {
		render(
			<ViewerHeader
				{...makeProps({
					step: { position: 1, total: 5, canPrev: false, canNext: true },
				})}
			/>,
		);
		expect(screen.getByTestId("viewer-step-prev")).toBeDisabled();
		expect(screen.getByTestId("viewer-step-next")).toBeEnabled();
	});

	it("every control keeps its name and a tooltip when a narrow header hides its text", () => {
		render(<ViewerHeader {...makeProps()} />);
		const header = document.querySelector(".shell-viewer-header")!;
		const controls = [
			...header.querySelectorAll<HTMLElement>(
				"button:not(.shell-viewer-picker__label)",
			),
		];
		expect(controls.length).toBeGreaterThan(8);
		for (const control of controls) {
			const name = control.getAttribute("aria-label");
			expect(name, control.outerHTML).toBeTruthy();
			expect(control.getAttribute("title"), control.outerHTML).toBe(name);
		}
		expect(screen.getByRole("tab", { name: "Changes 5" })).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Side by side" }),
		).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Tree" })).toBeInTheDocument();
	});

	it("marks every text label so a narrow header can hide it", () => {
		render(<ViewerHeader {...makeProps()} />);
		const labels = [
			...document.querySelectorAll(".shell-viewer-header__label"),
		].map((el) => el.textContent);
		expect(labels).toEqual(
			expect.arrayContaining([
				"Files",
				"Changes",
				"Commits",
				"Tree",
				"Full",
				"Unified",
				"Side by side",
				"Mark viewed",
			]),
		);
	});

	it("the viewed count has a word a narrow header can shrink without dropping the count", () => {
		render(<ViewerHeader {...makeProps()} />);
		const progress = screen.getByTestId("viewer-progress");
		expect(
			progress.querySelector(".shell-viewer-header__progress-word"),
		).toHaveTextContent("viewed");
		expect(progress.textContent?.startsWith("1/5")).toBe(true);
	});

	it.each(["split", "full", "forced-full"] as const)(
		"exposes the %s presentation so the narrow tiers can tell a split from Full",
		(presentation) => {
			render(<ViewerHeader {...makeProps({ presentation })} />);
			expect(document.querySelector(".shell-viewer-header")).toHaveAttribute(
				"data-presentation",
				presentation,
			);
		},
	);

	it.each([
		["files", filesSubject, null],
		["changes", undefined, undefined],
		["commits", commitsSubject, undefined],
	] as const)(
		"exposes the %s mode so the narrow tier hides the tab count only in Changes",
		(mode, subject, step) => {
			render(
				<ViewerHeader
					{...makeProps({
						mode,
						...(subject ? { subject } : {}),
						...(step === null ? { step: null } : {}),
					})}
				/>,
			);
			expect(document.querySelector(".shell-viewer-header")).toHaveAttribute(
				"data-mode",
				mode,
			);
		},
	);
});
