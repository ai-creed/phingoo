// @vitest-environment node
import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { resolveAttentionEvalConfig } from "../../../../services/attention/shadow/config";

const DEFAULT = join(tmpdir(), "attention-eval-default");
const MIB = 1024 * 1024;

function resolve(env: Record<string, string>, isPackaged = false) {
	return resolveAttentionEvalConfig({ env, isPackaged, defaultDir: DEFAULT });
}

describe("resolveAttentionEvalConfig", () => {
	it("is off by default and ignores environment opt-in when packaged", () => {
		expect(resolve({}, false)).toBeUndefined();
		expect(resolve({ PHINGOO_ATTENTION_EVAL: "0" }, false)).toBeUndefined();
		expect(resolve({ PHINGOO_ATTENTION_EVAL: "true" })).toBeUndefined();
		expect(
			resolve(
				{
					PHINGOO_ATTENTION_EVAL: "1",
					PHINGOO_ATTENTION_EVAL_DIR: "/tmp/x",
				},
				true,
			),
		).toBeUndefined();
		expect(resolve({ PHINGOO_ATTENTION_EVAL: "1" }, false)).toEqual({
			dir: DEFAULT,
			maxBytes: 200 * MIB,
			retentionDays: 7,
		});
	});

	it("requires explicit consent and fixes the packaged location and cap", () => {
		const options = {
			isPackaged: true,
			defaultDir: DEFAULT,
			env: {
				PHINGOO_ATTENTION_EVAL: "1",
				PHINGOO_ATTENTION_EVAL_DIR: "/somewhere/else",
				PHINGOO_ATTENTION_EVAL_MAX_MB: "999",
			},
		};
		expect(
			resolveAttentionEvalConfig({ ...options, enabled: false }),
		).toBeUndefined();
		expect(
			resolveAttentionEvalConfig({
				...options,
				isPackaged: false,
				enabled: false,
			}),
		).toBeUndefined();
		expect(resolveAttentionEvalConfig({ ...options, enabled: true })).toEqual({
			dir: DEFAULT,
			maxBytes: 200 * MIB,
			retentionDays: 7,
		});
	});

	it("takes the folder from the environment", () => {
		const dir = join(tmpdir(), "attention-eval-chosen");
		expect(
			resolve({
				PHINGOO_ATTENTION_EVAL: "1",
				PHINGOO_ATTENTION_EVAL_DIR: dir,
			})?.dir,
		).toBe(dir);
	});

	it.each([
		["50", 50 * MIB],
		["-1", 200 * MIB],
		["abc", 200 * MIB],
		["0", 200 * MIB],
		["", 200 * MIB],
		["Infinity", 200 * MIB],
	])("reads the space cap %j and rejects nonsense", (raw, bytes) => {
		expect(
			resolve({
				PHINGOO_ATTENTION_EVAL: "1",
				PHINGOO_ATTENTION_EVAL_MAX_MB: raw,
			})?.maxBytes,
		).toBe(bytes);
	});

	it.each([
		["a folder", (inside: string) => inside],
		[
			"a link to a folder that does not exist yet",
			(inside: string) => {
				const link = join(mkdtempSync(join(tmpdir(), "cfg-")), "private-name");
				symlinkSync(inside, link);
				return link;
			},
		],
	])("refuses %s inside Git", (_what, dirFor) => {
		const repo = mkdtempSync(join(tmpdir(), "cfg-"));
		mkdirSync(join(repo, ".git"));
		const warn = vi.fn();
		const dir = dirFor(join(repo, "private-name"));
		expect(
			resolveAttentionEvalConfig({
				env: {
					PHINGOO_ATTENTION_EVAL: "1",
					PHINGOO_ATTENTION_EVAL_DIR: dir,
				},
				isPackaged: false,
				defaultDir: DEFAULT,
				warn,
			}),
		).toBeUndefined();
		expect(warn).toHaveBeenCalledTimes(1);
		expect(warn.mock.calls[0]?.[0]).toContain("PHINGOO_ATTENTION_EVAL_DIR");
		expect(warn.mock.calls[0]?.[0]).not.toContain("private-name");
	});
});
