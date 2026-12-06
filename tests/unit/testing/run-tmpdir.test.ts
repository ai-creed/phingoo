import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import { describe, expect, it } from "vitest";

// Many tests create temp folders and never remove them (12,954 had piled up by
// 2026-12-06). The global setup gives each run its own temp folder and deletes it
// when the run ends, so tests do not need their own cleanup.
describe("test run temp folder", () => {
	it("points tmpdir() at a folder owned by this run", () => {
		expect(basename(tmpdir())).toMatch(/^ai14all-test-run-/);
		expect(basename(dirname(tmpdir()))).not.toMatch(/^ai14all-test-run-/);
	});
});
