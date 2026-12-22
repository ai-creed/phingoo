import { describe, expect, it } from "vitest";
import {
	changedStepState,
	commitStepState,
	stepChangedFile,
	stepCommit,
} from "../../../src/features/review/logic/viewer-stepping";

const e = [{ sha: "c3" }, { sha: "c2" }, { sha: "c1" }]; // newest first

describe("viewer-stepping", () => {
	it("stepCommit moves older on +1 and newer on -1", () => {
		expect(stepCommit(e, "c3", 1)).toBe("c2");
		expect(stepCommit(e, "c2", -1)).toBe("c3");
	});

	it("stepCommit stops at both ends", () => {
		expect(stepCommit(e, "c3", -1)).toBeNull();
		expect(stepCommit(e, "c1", 1)).toBeNull();
	});

	it("stepCommit with no selected commit: next selects the newest, previous does nothing", () => {
		expect(stepCommit(e, null, 1)).toBe("c3");
		expect(stepCommit(e, "zz", 1)).toBe("c3");
		expect(stepCommit(e, null, -1)).toBeNull();
		expect(stepCommit(e, "zz", -1)).toBeNull();
		expect(stepCommit([], null, 1)).toBeNull();
		expect(stepCommit([], "c1", 1)).toBeNull();
	});

	it("commitStepState disables previous on the newest and next on the oldest", () => {
		expect(commitStepState(e, "c3")).toEqual({
			position: 1,
			total: 3,
			canPrev: false,
			canNext: true,
		});
		expect(commitStepState(e, "c1")).toEqual({
			position: 3,
			total: 3,
			canPrev: true,
			canNext: false,
		});
	});

	it("commitStepState with no selection has no position and can only step next", () => {
		expect(commitStepState(e, null)).toEqual({
			position: 0,
			total: 3,
			canPrev: false,
			canNext: true,
		});
		expect(commitStepState([], null)).toEqual({
			position: 0,
			total: 0,
			canPrev: false,
			canNext: false,
		});
	});

	it("stepChangedFile wraps both ways", () => {
		const c = [{ path: "a" }, { path: "b" }, { path: "c" }];
		expect(stepChangedFile(c, "c", 1)).toBe("a");
		expect(stepChangedFile(c, "a", -1)).toBe("c");
		expect(stepChangedFile([{ path: "a" }], "a", 1)).toBeNull();
	});

	it("stepChangedFile starts at the first or last file with no selection", () => {
		const c = [{ path: "a" }, { path: "b" }, { path: "c" }];
		expect(stepChangedFile(c, null, 1)).toBe("a");
		expect(stepChangedFile(c, null, -1)).toBe("c");
		expect(stepChangedFile([], null, 1)).toBeNull();
	});

	it("changedStepState enables both ends when more than one file changed", () => {
		const c = [{ path: "a" }, { path: "b" }];
		expect(changedStepState(c, "a")).toEqual({
			position: 1,
			total: 2,
			canPrev: true,
			canNext: true,
		});
		expect(changedStepState([{ path: "a" }], "a")).toEqual({
			position: 1,
			total: 1,
			canPrev: false,
			canNext: false,
		});
	});
});
