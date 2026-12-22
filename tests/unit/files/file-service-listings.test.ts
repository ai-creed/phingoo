// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

const { execFileMock } = vi.hoisted(() => ({
	execFileMock: vi.fn(
		(
			_bin: string,
			_args: string[],
			_opts: unknown,
			callback: (
				error: null,
				result: { stdout: string; stderr: string },
			) => void,
		) => callback(null, { stdout: "", stderr: "" }),
	),
}));

vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	execFile: execFileMock,
}));

import { FileService } from "../../../services/files/file-service.js";

describe("FileService link listings", () => {
	it.each(["listAllUnignoredFiles", "listRootIgnoredFiles"] as const)(
		"%s bounds its git call with a timeout",
		async (method) => {
			execFileMock.mockClear();
			await new FileService()[method]("/tmp/anywhere");
			const options = execFileMock.mock.calls[0][2] as { timeout?: number };
			expect(options.timeout).toBeGreaterThan(0);
			expect(options.timeout).toBeLessThanOrEqual(60_000);
		},
	);
});
