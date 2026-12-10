import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT_ENV = "PHINGOO_TEST_RUN_TMPDIR";
const PREVIOUS_ENV = "PHINGOO_TEST_RUN_PREVIOUS_TMPDIR";

/**
 * Gives the test run its own temp folder. Workers, the app and the processes
 * tests spawn inherit TMPDIR, so every `tmpdir()` folder a test makes is removed
 * with the run by `removeRunTmpdir`, even when the test has no cleanup.
 */
export function createRunTmpdir(): void {
	// Under /tmp, not the per-user temp folder: that is 56 characters on macOS, and
	// one more folder level pushes test sockets past the 104-character limit.
	const base = process.platform === "win32" ? tmpdir() : "/tmp";
	const root = realpathSync(mkdtempSync(join(base, "phingoo-test-run-")));
	if (process.env.TMPDIR !== undefined)
		process.env[PREVIOUS_ENV] = process.env.TMPDIR;
	process.env[ROOT_ENV] = root;
	process.env.TMPDIR = root;
}

export function removeRunTmpdir(): void {
	const root = process.env[ROOT_ENV];
	if (root === undefined) return;
	const previous = process.env[PREVIOUS_ENV];
	if (previous === undefined) delete process.env.TMPDIR;
	else process.env.TMPDIR = previous;
	delete process.env[ROOT_ENV];
	delete process.env[PREVIOUS_ENV];
	rmSync(root, { recursive: true, force: true });
}

/** Vitest global setup: the returned function is its teardown. */
export default function setup(): () => void {
	createRunTmpdir();
	return removeRunTmpdir;
}
