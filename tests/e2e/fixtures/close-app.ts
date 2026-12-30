import { execFileSync } from "node:child_process";
import type { ElectronApplication } from "@playwright/test";

type Running = { pid: number; parent: number; command: string };

function running(): Running[] {
	return execFileSync("ps", ["-Ao", "pid=,ppid=,command="], {
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	})
		.split("\n")
		.flatMap((line) => {
			const parts = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
			return parts
				? [
						{
							pid: Number(parts[1]),
							parent: Number(parts[2]),
							command: parts[3]!,
						},
					]
				: [];
		});
}

/**
 * Close the Electron app with a hard-kill fallback.
 * `app.close()` can hang when Monaco or xterm hold the renderer, so we
 * race it against a short timeout and force-kill the process if needed.
 *
 * A killed app's helpers can outlive it on a busy machine, and they hold its
 * output open: the test worker would wait for them until its teardown fails.
 */
export async function closeApp(
	app: ElectronApplication | undefined,
): Promise<void> {
	if (!app) return;
	const proc = app.process();
	// Listed now: a helper whose app has exited no longer says whose it was.
	const helpers = running().filter(({ parent }) => parent === proc.pid);
	const closed = await Promise.race([
		app.close().then(() => true),
		new Promise<false>((resolve) => setTimeout(() => resolve(false), 5_000)),
	]);
	if (!proc.killed) proc.kill("SIGKILL");
	if (!closed) {
		const now = new Map(running().map((p) => [p.pid, p.command]));
		for (const { pid, command } of helpers) {
			if (now.get(pid) !== command) continue;
			try {
				process.kill(pid, "SIGKILL");
			} catch {
				// It ended by itself in between.
			}
		}
	}
	// Give the OS a moment to release file descriptors and ports before the
	// next Electron instance launches in a subsequent beforeAll.
	await new Promise<void>((resolve) => setTimeout(resolve, 500));
}
