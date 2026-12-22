import { render, screen, act, fireEvent } from "@testing-library/react";
import { CompanionViewer } from "../../../src/features/review/components/CompanionViewer";

function makeProps(
	overrides: Partial<React.ComponentProps<typeof CompanionViewer>> = {},
) {
	return {
		presentation: "split" as const,
		onClose: vi.fn(),
		onExitFull: vi.fn(),
		children: <button data-testid="viewer-child">content</button>,
		...overrides,
	};
}

describe("CompanionViewer", () => {
	it("renders in flow, not under document.body", () => {
		const { container } = render(<CompanionViewer {...makeProps()} />);
		const root = screen.getByTestId("review-expanded-portal");
		expect(container.contains(root)).toBe(true);
		expect(root.parentElement).not.toBe(document.body);
		expect(root).toHaveClass("shell-companion-viewer");
		expect(root).toHaveAttribute("tabindex", "-1");
	});

	it("renders children inside the viewer", () => {
		render(<CompanionViewer {...makeProps()} />);
		expect(screen.getByTestId("viewer-child")).toBeInTheDocument();
	});

	it("has no header of its own: Refresh, Full and Close live in ViewerHeader", () => {
		render(<CompanionViewer {...makeProps()} />);
		expect(screen.queryByRole("button")).toBe(
			screen.getByTestId("viewer-child"),
		);
	});

	it.each([
		["split", "onClose", "onExitFull"],
		["full", "onExitFull", "onClose"],
		["forced-full", "onClose", "onExitFull"],
	] as const)(
		"Esc in %s calls %s and not %s",
		(presentation, called, other) => {
			const props = makeProps({ presentation });
			render(<CompanionViewer {...props} />);
			fireEvent.keyDown(screen.getByTestId("viewer-child"), { key: "Escape" });
			expect(props[called]).toHaveBeenCalledTimes(1);
			expect(props[other]).not.toHaveBeenCalled();
		},
	);

	it("Esc from outside the viewer does nothing", () => {
		const props = makeProps();
		render(<CompanionViewer {...props} />);
		fireEvent.keyDown(document.body, { key: "Escape" });
		expect(props.onClose).not.toHaveBeenCalled();
		expect(props.onExitFull).not.toHaveBeenCalled();
	});

	it("Esc that was defaultPrevented does nothing", () => {
		const props = makeProps();
		render(<CompanionViewer {...props} />);
		const event = new KeyboardEvent("keydown", {
			key: "Escape",
			cancelable: true,
			bubbles: true,
		});
		event.preventDefault();
		act(() => {
			screen.getByTestId("viewer-child").dispatchEvent(event);
		});
		expect(props.onClose).not.toHaveBeenCalled();
	});

	it("keeps the same root and focused child when the presentation changes", () => {
		const props = makeProps({ presentation: "full" });
		const { rerender } = render(<CompanionViewer {...props} />);
		const root = screen.getByTestId("review-expanded-portal");
		const child = screen.getByTestId("viewer-child");
		child.focus();
		rerender(<CompanionViewer {...props} presentation="split" />);
		expect(screen.getByTestId("review-expanded-portal")).toBe(root);
		expect(screen.getByTestId("viewer-child")).toBe(child);
		expect(document.activeElement).toBe(child);
		expect(root).toHaveAttribute("data-presentation", "split");
	});
});
