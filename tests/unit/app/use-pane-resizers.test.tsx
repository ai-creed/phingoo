import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { usePaneResizers } from "../../../src/app/hooks/use-pane-resizers";

function startDrag(
	result: { current: ReturnType<typeof usePaneResizers> },
	clientX: number,
) {
	act(() => {
		result.current.handleReviewRailResizeStart({
			preventDefault: () => {},
			clientX,
		} as never);
	});
}

describe("usePaneResizers review rail width", () => {
	it("starts from the stored width", () => {
		const { result } = renderHook(() =>
			usePaneResizers({ reviewRailWidth: 400 }),
		);
		expect(result.current.reviewRailWidth).toBe(400);
	});

	it("writes the final rounded width back once, on mouseup", () => {
		const commit = vi.fn();
		const { result } = renderHook(() =>
			usePaneResizers({
				reviewRailWidth: 320,
				onReviewRailWidthCommit: commit,
			}),
		);
		startDrag(result, 100);
		act(() => {
			window.dispatchEvent(new MouseEvent("mousemove", { clientX: 150.4 }));
		});
		expect(commit).not.toHaveBeenCalled();
		act(() => {
			window.dispatchEvent(new MouseEvent("mouseup"));
		});
		expect(commit).toHaveBeenCalledTimes(1);
		expect(commit).toHaveBeenCalledWith(370);
	});

	it("does not write when the pointer never moved", () => {
		const commit = vi.fn();
		const { result } = renderHook(() =>
			usePaneResizers({
				reviewRailWidth: 320,
				onReviewRailWidthCommit: commit,
			}),
		);
		startDrag(result, 100);
		act(() => {
			window.dispatchEvent(new MouseEvent("mouseup"));
		});
		expect(commit).not.toHaveBeenCalled();
	});
});
