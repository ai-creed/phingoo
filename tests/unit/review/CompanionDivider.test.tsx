import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { CompanionDivider } from "../../../src/features/review/components/CompanionDivider";

function setup(rect: Partial<DOMRect> = { left: 0, width: 1000 }) {
	const workArea = document.createElement("div");
	workArea.getBoundingClientRect = () => rect as DOMRect;
	const workAreaRef = createRef<HTMLElement>();
	(workAreaRef as { current: HTMLElement | null }).current = workArea;
	const handlers = {
		onRatio: vi.fn(),
		onCommit: vi.fn(),
		onReset: vi.fn(),
	};
	render(<CompanionDivider workAreaRef={workAreaRef} {...handlers} />);
	return { divider: screen.getByTestId("companion-divider"), ...handlers };
}

describe("CompanionDivider", () => {
	it("is a vertical separator", () => {
		const { divider } = setup();
		expect(divider).toHaveAttribute("role", "separator");
		expect(divider).toHaveAttribute("aria-orientation", "vertical");
	});

	it("drag reports the clamped ratio while moving and commits once on mouseup", () => {
		const { divider, onRatio, onCommit } = setup();
		fireEvent.mouseDown(divider, { clientX: 500 });
		fireEvent.mouseMove(document, { clientX: 800 });
		expect(onRatio).toHaveBeenLastCalledWith(0.3);
		fireEvent.mouseMove(document, { clientX: 500 });
		expect(onRatio).toHaveBeenLastCalledWith(0.5);
		expect(onCommit).not.toHaveBeenCalled();
		fireEvent.mouseUp(document);
		expect(onCommit).toHaveBeenCalledTimes(1);
		expect(onCommit).toHaveBeenCalledWith(0.5);
	});

	it("clamps at both bounds", () => {
		const { divider, onRatio } = setup();
		fireEvent.mouseDown(divider, { clientX: 500 });
		fireEvent.mouseMove(document, { clientX: 0 });
		expect(onRatio).toHaveBeenLastCalledWith(0.7);
		fireEvent.mouseMove(document, { clientX: 1000 });
		expect(onRatio).toHaveBeenLastCalledWith(0.3);
	});

	it("stops tracking after mouseup", () => {
		const { divider, onRatio } = setup();
		fireEvent.mouseDown(divider, { clientX: 500 });
		fireEvent.mouseMove(document, { clientX: 600 });
		fireEvent.mouseUp(document);
		onRatio.mockClear();
		fireEvent.mouseMove(document, { clientX: 700 });
		expect(onRatio).not.toHaveBeenCalled();
	});

	it("a press without movement commits nothing", () => {
		const { divider, onCommit } = setup();
		fireEvent.mouseDown(divider, { clientX: 500 });
		fireEvent.mouseUp(document);
		expect(onCommit).not.toHaveBeenCalled();
	});

	it("writes no ratio when the work area has no width", () => {
		const { divider, onRatio, onCommit } = setup({ left: 0, width: 0 });
		fireEvent.mouseDown(divider, { clientX: 0 });
		fireEvent.mouseMove(document, { clientX: 10 });
		fireEvent.mouseUp(document);
		expect(onRatio).not.toHaveBeenCalled();
		expect(onCommit).not.toHaveBeenCalled();
	});

	it("double-click calls onReset", () => {
		const { divider, onReset } = setup();
		fireEvent.doubleClick(divider);
		expect(onReset).toHaveBeenCalledTimes(1);
	});
});
