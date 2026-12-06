import { describe, expect, it } from "vitest";
import {
	isLegacyAppRunning,
	processStartTime,
} from "../../../../../services/platform/legacy-migration/legacy-app-probe";

const returning = (out: string) => () => out;
const failing = (status?: number) => () => {
	throw Object.assign(
		new Error("boom"),
		status === undefined ? {} : { status },
	);
};

describe("isLegacyAppRunning", () => {
	it("darwin: true when a line ends with the legacy bundle binary", () => {
		const out =
			"/sbin/launchd\n/Applications/ai-14all.app/Contents/MacOS/ai-14all\n";
		expect(isLegacyAppRunning("darwin", returning(out))).toBe(true);
	});
	it("darwin: false for Phingoo and unrelated processes", () => {
		const out =
			"/Applications/Phingoo.app/Contents/MacOS/Phingoo\n/sbin/launchd\n";
		expect(isLegacyAppRunning("darwin", returning(out))).toBe(false);
	});
	it("win32: true when output contains the legacy image name", () => {
		const out = '"ai-14all.exe","1234","Console","1","50,000 K"\r\n';
		expect(isLegacyAppRunning("win32", returning(out))).toBe(true);
	});
	it("win32: false when tasklist reports no match", () => {
		const out =
			"INFO: No tasks are running which match the specified criteria.\r\n";
		expect(isLegacyAppRunning("win32", returning(out))).toBe(false);
	});
	it("linux: true when a trimmed line equals ai-14all", () => {
		expect(isLegacyAppRunning("linux", returning("bash\n  ai-14all \n"))).toBe(
			true,
		);
	});
	it("linux: false for Phingoo and partial names", () => {
		expect(
			isLegacyAppRunning("linux", returning("Phingoo\nai-14all-helper\n")),
		).toBe(false);
	});
	it("fails closed when run throws", () => {
		expect(isLegacyAppRunning("darwin", failing())).toBe(true);
		expect(isLegacyAppRunning("win32", failing(1))).toBe(true);
		expect(isLegacyAppRunning("linux", failing())).toBe(true);
	});
	it("uses the documented commands", () => {
		const calls: Array<[string, string[]]> = [];
		const run = (cmd: string, args: string[]) => {
			calls.push([cmd, args]);
			return "";
		};
		isLegacyAppRunning("darwin", run);
		isLegacyAppRunning("linux", run);
		isLegacyAppRunning("win32", run);
		expect(calls).toEqual([
			["ps", ["-axo", "comm="]],
			["ps", ["-eo", "comm="]],
			["tasklist", ["/FO", "CSV", "/NH", "/FI", "IMAGENAME eq ai-14all.exe"]],
		]);
	});
});

describe("processStartTime", () => {
	it("darwin/linux: returns trimmed output and queries ps", () => {
		const calls: Array<[string, string[]]> = [];
		const run = (cmd: string, args: string[]) => {
			calls.push([cmd, args]);
			return "Sat Dec  6 10:00:00 2026\n";
		};
		expect(processStartTime("darwin", 42, run)).toBe(
			"Sat Dec  6 10:00:00 2026",
		);
		expect(processStartTime("linux", 42, run)).toBe("Sat Dec  6 10:00:00 2026");
		expect(calls[0]).toEqual(["ps", ["-o", "lstart=", "-p", "42"]]);
	});
	it("darwin/linux: exit status 1 or empty output means no such process", () => {
		expect(processStartTime("darwin", 42, failing(1))).toBeNull();
		expect(processStartTime("linux", 42, returning("  \n"))).toBeNull();
	});
	it("darwin/linux: other failures are unknown", () => {
		expect(processStartTime("darwin", 42, failing(2))).toBe("unknown");
		expect(processStartTime("linux", 42, failing())).toBe("unknown");
	});
	it("win32: returns trimmed ISO time via powershell", () => {
		const calls: Array<[string, string[]]> = [];
		const run = (cmd: string, args: string[]) => {
			calls.push([cmd, args]);
			return "2026-12-06T10:00:00.0000000Z\r\n";
		};
		expect(processStartTime("win32", 7, run)).toBe(
			"2026-12-06T10:00:00.0000000Z",
		);
		expect(calls[0]).toEqual([
			"powershell",
			[
				"-NoProfile",
				"-Command",
				"$p = Get-Process -Id 7 -ErrorAction SilentlyContinue; if ($p) { $p.StartTime.ToUniversalTime().ToString('o') }",
			],
		]);
	});
	it("win32: empty output with exit 0 is null", () => {
		expect(processStartTime("win32", 7, returning("\r\n"))).toBeNull();
	});
	it("win32: missing process (exit status 1, empty stdout) is null", () => {
		expect(processStartTime("win32", 7, failing(1))).toBeNull();
		const withEmptyStdout = () => {
			throw Object.assign(new Error("boom"), { status: 1, stdout: "\r\n" });
		};
		expect(processStartTime("win32", 7, withEmptyStdout)).toBeNull();
	});
	it("win32: other failures are unknown", () => {
		expect(processStartTime("win32", 7, failing(2))).toBe("unknown");
		expect(processStartTime("win32", 7, failing())).toBe("unknown");
		const withOutput = () => {
			throw Object.assign(new Error("boom"), { status: 1, stdout: "oops" });
		};
		expect(processStartTime("win32", 7, withOutput)).toBe("unknown");
	});
});
