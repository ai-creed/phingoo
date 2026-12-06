type Run = (cmd: string, args: string[]) => string;

const DARWIN_SUFFIX = "/ai-14all.app/Contents/MacOS/ai-14all";

/** Fail-closed: any probe failure reports the legacy app as running. */
export function isLegacyAppRunning(
	platform: NodeJS.Platform,
	run: Run,
): boolean {
	try {
		if (platform === "win32") {
			const out = run("tasklist", [
				"/FO",
				"CSV",
				"/NH",
				"/FI",
				"IMAGENAME eq ai-14all.exe",
			]);
			return out.includes('"ai-14all.exe"');
		}
		if (platform === "darwin") {
			return run("ps", ["-axo", "comm="])
				.split("\n")
				.some((line) => line.trim().endsWith(DARWIN_SUFFIX));
		}
		return run("ps", ["-eo", "comm="])
			.split("\n")
			.some((line) => line.trim() === "ai-14all");
	} catch {
		return true;
	}
}

export function processStartTime(
	platform: NodeJS.Platform,
	pid: number,
	run: Run,
): string | null | "unknown" {
	try {
		const out =
			platform === "win32"
				? run("powershell", [
						"-NoProfile",
						"-Command",
						`$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue; if ($p) { $p.StartTime.ToUniversalTime().ToString('o') }`,
					])
				: run("ps", ["-o", "lstart=", "-p", String(pid)]);
		return out.trim() === "" ? null : out.trim();
	} catch (error) {
		const { status, stdout } = error as { status?: number; stdout?: unknown };
		if (status !== 1) return "unknown";
		if (platform !== "win32") return null;
		// Defence in depth: PowerShell exiting 1 with no output means no process.
		return String(stdout ?? "").trim() === "" ? null : "unknown";
	}
}
