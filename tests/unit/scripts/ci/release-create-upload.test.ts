import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = resolve("scripts/ci/release-create-upload.sh");

/**
 * A fake `gh` that logs each call. `exists` says whether the Release is
 * already there (e.g. a Windows job created it first); create then fails as
 * the real CLI does.
 */
function run(dir: string, state: { exists: boolean; viewFails?: boolean }) {
	const log = join(dir, "calls.log");
	writeFileSync(
		join(dir, "gh"),
		`#!/usr/bin/env bash
echo "$*" >> "${log}"
case "$1 $2" in
  "release create") ${state.exists ? 'echo "a release with the same tag name already exists: v1.2.3" >&2; exit 1' : "exit 0"} ;;
  "release view") ${state.exists && !state.viewFails ? "exit 0" : 'echo "release not found" >&2; exit 1'} ;;
  "release upload") exit 0 ;;
esac
exit 3
`,
	);
	chmodSync(join(dir, "gh"), 0o755);
	const result = spawnSync(
		"bash",
		[SCRIPT, "v1.2.3", "release/a.dmg", "release/latest-mac.yml"],
		{
			env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
			encoding: "utf8",
		},
	);
	let calls: string[] = [];
	try {
		calls = readFileSync(log, "utf8").trim().split("\n");
	} catch {
		calls = [];
	}
	return { status: result.status, stderr: result.stderr, calls };
}

describe.skipIf(process.platform === "win32")(
	"release-create-upload.sh",
	() => {
		let dir: string;
		beforeEach(() => {
			dir = mkdtempSync(join(tmpdir(), "release-upload-"));
		});
		afterEach(() => rmSync(dir, { recursive: true, force: true }));

		it("creates the Release, then uploads every asset", () => {
			const r = run(dir, { exists: false });
			expect(r.status).toBe(0);
			expect(r.calls[0]).toMatch(/^release create v1\.2\.3 /);
			expect(r.calls.at(-1)).toBe(
				"release upload v1.2.3 release/a.dmg release/latest-mac.yml --clobber",
			);
		});

		it("still uploads when another job created the Release first", () => {
			const r = run(dir, { exists: true });
			expect(r.status).toBe(0);
			expect(r.calls).toEqual([
				expect.stringMatching(/^release create v1\.2\.3 /),
				"release view v1.2.3",
				"release upload v1.2.3 release/a.dmg release/latest-mac.yml --clobber",
			]);
		});

		it("fails without uploading when create fails and no Release exists", () => {
			const r = run(dir, { exists: true, viewFails: true });
			expect(r.status).not.toBe(0);
			expect(r.stderr).toContain("already exists");
			expect(r.calls.some((c) => c.startsWith("release upload"))).toBe(false);
		});
	},
);
