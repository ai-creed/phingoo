import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";

// Ending a recorded CLI for good. `pty.kill()` signals the pty's child only;
// agent CLIs start helpers (node workers, MCP servers, language servers,
// shells running tools) that outlive it — about 45 orphaned Gemini CLI
// processes once piled up on the recording host and distorted every timing
// measured after them. So a recording ends by killing everything that
// belongs to it:
//
// 1. descendants of the pty child, by parent pid (transitively);
// 2. members of its process group and of its session (the pty child is a
//    session leader, so both ids equal its pid; they survive the leader);
// 3. on Linux, any process whose environment carries the recording's
//    marker variable — that also finds helpers that detached into their own
//    session and were re-parented to init.
//
// SIGTERM first, SIGKILL for whatever is left after the grace period.

type Proc = { pid: number; ppid: number; pgid: number; sid: number | null };

function listProcesses(): Proc[] {
	if (process.platform === "win32") return [];
	const withSid = process.platform === "linux";
	let out: string;
	try {
		out = execFileSync(
			"ps",
			["-A", "-o", withSid ? "pid=,ppid=,pgid=,sid=" : "pid=,ppid=,pgid="],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
		);
	} catch {
		return [];
	}
	const procs: Proc[] = [];
	for (const line of out.split("\n")) {
		const n = line.trim().split(/\s+/).map(Number);
		if (n.length < 3 || n.some((v) => !Number.isInteger(v))) continue;
		procs.push({ pid: n[0], ppid: n[1], pgid: n[2], sid: n[3] ?? null });
	}
	return procs;
}

function pidsWithEnv(marker: string): number[] {
	if (process.platform !== "linux") return [];
	const needle = Buffer.from(marker);
	const pids: number[] = [];
	let entries: string[];
	try {
		entries = readdirSync("/proc");
	} catch {
		return [];
	}
	for (const name of entries) {
		if (!/^\d+$/.test(name)) continue;
		try {
			const env = readFileSync(`/proc/${name}/environ`);
			const at = env.indexOf(needle);
			// A whole `NAME=value` entry, not a substring of another one.
			if (
				at >= 0 &&
				(at === 0 || env[at - 1] === 0) &&
				(at + needle.length === env.length || env[at + needle.length] === 0)
			) {
				pids.push(Number(name));
			}
		} catch {
			// Gone already, or another user's process.
		}
	}
	return pids;
}

export type TreeOptions = {
	/** `NAME=value` the recorded CLI was started with (Linux only). */
	envMarker?: string;
};

/** Every live process that belongs to the tree rooted at `rootPid`. */
export function processTree(
	rootPid: number,
	options: TreeOptions = {},
): number[] {
	const procs = listProcesses();
	const found = new Set<number>();
	for (const p of procs) {
		if (p.pid === rootPid || p.pgid === rootPid || p.sid === rootPid) {
			found.add(p.pid);
		}
	}
	if (options.envMarker) {
		for (const pid of pidsWithEnv(options.envMarker)) found.add(pid);
	}
	for (let grew = true; grew; ) {
		grew = false;
		for (const p of procs) {
			if (!found.has(p.pid) && found.has(p.ppid)) {
				found.add(p.pid);
				grew = true;
			}
		}
	}
	// Never this process (it carries no marker, but be certain) nor init.
	found.delete(process.pid);
	found.delete(1);
	found.delete(0);
	return [...found];
}

function signalAll(pids: readonly number[], signal: NodeJS.Signals): void {
	for (const pid of pids) {
		try {
			process.kill(pid, signal);
		} catch {
			// Already gone.
		}
	}
}

/**
 * Kill the whole tree of a recorded CLI. Resolves with the pids that were
 * signalled; safe to call after the root has already exited (its group,
 * session and marked processes are still found).
 */
export async function killProcessTree(
	rootPid: number,
	options: TreeOptions & { graceMs?: number } = {},
): Promise<number[]> {
	if (process.platform === "win32") {
		try {
			execFileSync("taskkill", ["/pid", String(rootPid), "/T", "/F"], {
				stdio: "ignore",
			});
		} catch {
			// Already gone.
		}
		return [rootPid];
	}
	const first = processTree(rootPid, options);
	signalAll(first, "SIGTERM");
	const deadline = Date.now() + (options.graceMs ?? 1500);
	let left = first;
	while (left.length > 0 && Date.now() < deadline) {
		await new Promise((r) => setTimeout(r, 100));
		// Re-read: a dying helper may have started another on its way out.
		left = processTree(rootPid, options);
	}
	signalAll(left, "SIGKILL");
	return [...new Set([...first, ...left])];
}
