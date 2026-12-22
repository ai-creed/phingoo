// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

const { runMock } = vi.hoisted(() => ({
	runMock: vi.fn(async () => ({ ok: true, stdout: "", stderr: "" })),
}));

vi.mock("../../../../services/git/git-command-runner.js", () => ({
	GitCommandRunner: class {
		run = runMock;
	},
}));

import { GitService } from "../../../../services/git/git-service.js";

describe("GitService.listChangedFiles argv", () => {
	it("runs status without taking optional locks", async () => {
		await new GitService().listChangedFiles("/tmp/anywhere");
		const call = runMock.mock.calls[0] as unknown as [{ args: string[] }];
		const args = call[0].args;
		expect(args.indexOf("--no-optional-locks")).toBe(0);
		expect(args.slice(1)).toEqual([
			"status",
			"--porcelain=v1",
			"-z",
			"--untracked-files=all",
		]);
	});
});
