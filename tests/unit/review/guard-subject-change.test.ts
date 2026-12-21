import { describe, expect, it, vi } from "vitest";

const gateMock = vi.hoisted(() => vi.fn());
const editorsMounted = vi.hoisted(() => ({ value: true }));
vi.mock("../../../src/features/viewer/inline-editor-registry", () => ({
	runInlineEditorDirtyGate: gateMock,
	hasInlineEditorsRegistered: () => editorsMounted.value,
}));

import { guardSubjectChange } from "../../../src/features/review/logic/guard-subject-change";

describe("guardSubjectChange", () => {
	it("runs the change on proceed and not on cancel", async () => {
		const change = vi.fn();
		expect(await guardSubjectChange(change, async () => "cancel")).toBe(false);
		expect(change).not.toHaveBeenCalled();
		expect(await guardSubjectChange(change, async () => "proceed")).toBe(true);
		expect(change).toHaveBeenCalledTimes(1);
	});

	it("defaults the gate to the inline editor dirty gate", async () => {
		editorsMounted.value = true;
		gateMock.mockResolvedValueOnce("cancel");
		const change = vi.fn();
		expect(await guardSubjectChange(change)).toBe(false);
		expect(gateMock).toHaveBeenCalledTimes(1);
		expect(change).not.toHaveBeenCalled();
	});

	it("runs the change synchronously when no editor is mounted", () => {
		editorsMounted.value = false;
		gateMock.mockClear();
		const change = vi.fn();
		void guardSubjectChange(change);
		expect(change).toHaveBeenCalledTimes(1);
		expect(gateMock).not.toHaveBeenCalled();
	});
});
