import { describe, expect, it } from "vitest";
import { createPtyResizeGate } from "../../../src/features/terminals/logic/pty-resize-gate";

const box = { width: 800, height: 400 };
const wider = { width: 801, height: 400 };

describe("pty resize gate", () => {
	it("fit gate: fits the first box, then only a changed box", () => {
		const g = createPtyResizeGate();
		expect(g.shouldFit(box, "direct")).toBe(true);
		expect(g.shouldFit(box, "direct")).toBe(false);
		expect(g.shouldFit(wider, "direct")).toBe(true);
	});

	it("fit gate: armed, an unchanged box fits and sends exactly once", () => {
		const g = createPtyResizeGate();
		g.shouldFit(box, "direct");
		g.shouldSend(80, 24);
		g.arm();
		expect(g.shouldFit(box, "direct")).toBe(true);
		expect(g.shouldSend(80, 24)).toBe(true);
		expect(g.shouldFit(box, "direct")).toBe(false);
	});

	it("fit gate: the observer never starts the first fit and ignores the armed state", () => {
		const g = createPtyResizeGate();
		g.arm();
		expect(g.shouldFit(box, "observer")).toBe(false);
		expect(g.shouldFit(box, "direct")).toBe(true);
		g.shouldSend(80, 24);
		g.arm();
		expect(g.shouldFit(box, "observer")).toBe(false);
		expect(g.shouldFit(wider, "observer")).toBe(true);
	});

	it("resize gate: sends the first size, then only changes", () => {
		const g = createPtyResizeGate();
		expect(g.shouldSend(80, 24)).toBe(true);
		expect(g.shouldSend(80, 24)).toBe(false);
		expect(g.shouldSend(81, 24)).toBe(true);
	});
});
