import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { parse as parseToml } from "smol-toml";

export type CliResult = { code: number; stdout: string; stderr: string };
/** Resolves for any exit code; rejects on spawn error or timeout. */
export type RunCli = (args: string[]) => Promise<CliResult>;

const DEFAULT_TIMEOUT_MS = 30_000;

export function runCliWith(
	cliPath: string,
	opts: { timeoutMs?: number } = {},
): RunCli {
	const timeout = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	return (args) =>
		new Promise<CliResult>((resolve, reject) => {
			execFile(cliPath, args, { timeout }, (err, stdout, stderr) => {
				if (!err) {
					resolve({ code: 0, stdout: String(stdout), stderr: String(stderr) });
					return;
				}
				const e = err as NodeJS.ErrnoException & {
					killed?: boolean;
					signal?: string | null;
				};
				if (typeof e.code === "number" && !e.killed && !e.signal) {
					resolve({
						code: e.code,
						stdout: String(stdout),
						stderr: String(stderr),
					});
					return;
				}
				reject(err);
			});
		});
}

export type ProbeKind = "present" | "absent" | "indeterminate";
export type ProbeResult = { kind: ProbeKind; detail: string | null };
export type ListSpec = {
	args: string[];
	parse: (stdout: string) => string[] | null;
};

function errMessage(err: unknown): string {
	return err instanceof Error ? err.message : String(err);
}

/** Only a positively confirmed absence returns "absent"; any doubt is "indeterminate". */
export async function probeRegistration(
	run: RunCli,
	name: string,
	getArgs: string[],
	list: ListSpec,
): Promise<ProbeResult> {
	try {
		const got = await run(getArgs);
		if (got.code === 0) return { kind: "present", detail: null };
		const listed = await run(list.args);
		if (listed.code !== 0) {
			const out = listed.stderr.trim() || listed.stdout.trim() || "(no output)";
			return {
				kind: "indeterminate",
				detail: `list exited ${listed.code}: ${out}`,
			};
		}
		const names = list.parse(listed.stdout);
		if (names === null) {
			return { kind: "indeterminate", detail: "unrecognised list output" };
		}
		return names.includes(name)
			? { kind: "present", detail: null }
			: { kind: "absent", detail: null };
	} catch (err) {
		return { kind: "indeterminate", detail: errMessage(err) };
	}
}

export function parseClaudeMcpList(stdout: string): string[] | null {
	const lines = stdout
		.split(/\r?\n/)
		.map((l) => l.trimEnd())
		.filter(
			(l) => l.trim() !== "" && !l.startsWith("Checking MCP server health"),
		);
	if (lines.length === 1 && lines[0].startsWith("No MCP servers configured")) {
		return [];
	}
	if (lines.length === 0) return null;
	const names: string[] = [];
	for (const line of lines) {
		const m = /^([^\s:]+): \S.* - [✓✗⚠]/u.exec(line);
		if (!m) return null;
		names.push(m[1]);
	}
	return names;
}

export function parseCodexMcpListJson(stdout: string): string[] | null {
	let data: unknown;
	try {
		data = JSON.parse(stdout);
	} catch {
		return null;
	}
	if (Array.isArray(data)) {
		const names: string[] = [];
		for (const item of data) {
			const name = (item as { name?: unknown } | null)?.name;
			if (typeof name !== "string") return null;
			names.push(name);
		}
		return names;
	}
	if (data !== null && typeof data === "object") return Object.keys(data);
	return null;
}

export async function removeAndConfirmAbsent(
	run: RunCli,
	opts: {
		providerName: string;
		label: string;
		name: string;
		removeArgs: string[];
		getArgs: string[];
		list: ListSpec;
	},
): Promise<void> {
	try {
		await run(opts.removeArgs);
	} catch (err) {
		throw new Error(
			`Couldn't confirm the ${opts.label} registration was removed from ${opts.providerName}: ${errMessage(err)}`,
		);
	}
	const probe = await probeRegistration(
		run,
		opts.name,
		opts.getArgs,
		opts.list,
	);
	if (probe.kind === "absent") return;
	const detail =
		probe.kind === "present" ? "it is still registered" : probe.detail;
	throw new Error(
		`Couldn't confirm the ${opts.label} registration was removed from ${opts.providerName}: ${detail}`,
	);
}

export type RegistrationSource = {
	kind: "claude-json" | "codex-toml" | "ezio-mcp-json";
	path: string;
};
export type ConfigRead =
	| { kind: "missing" }
	| { kind: "ok"; names: string[] }
	| { kind: "unreadable"; detail: string };

function keysOf(value: unknown): string[] {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? Object.keys(value)
		: [];
}

export async function readConfigRegistrations(
	source: RegistrationSource,
): Promise<ConfigRead> {
	let text: string;
	try {
		text = await readFile(source.path, "utf-8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") {
			return { kind: "missing" };
		}
		return { kind: "unreadable", detail: errMessage(err) };
	}
	try {
		if (source.kind === "codex-toml") {
			const doc = parseToml(text) as Record<string, unknown>;
			return { kind: "ok", names: keysOf(doc.mcp_servers) };
		}
		const doc: unknown = JSON.parse(text);
		if (doc === null || typeof doc !== "object" || Array.isArray(doc)) {
			return {
				kind: "unreadable",
				detail: "top-level value is not an object",
			};
		}
		return {
			kind: "ok",
			names: keysOf((doc as Record<string, unknown>).mcpServers),
		};
	} catch (err) {
		return { kind: "unreadable", detail: errMessage(err) };
	}
}

/** CLI-less confirmation for uninstall: resolves only when the config provably lacks `names`. */
export async function assertAbsentInConfig(
	source: RegistrationSource,
	names: string[],
	providerName: string,
): Promise<void> {
	const read = await readConfigRegistrations(source);
	if (read.kind === "missing") return;
	const prefix = `Couldn't confirm the registrations were removed from ${providerName}: the CLI is not available and ${source.path}`;
	if (read.kind === "unreadable") {
		throw new Error(`${prefix} is unreadable: ${read.detail}`);
	}
	const found = names.filter((n) => read.names.includes(n));
	if (found.length > 0) throw new Error(`${prefix} lists ${found.join(", ")}`);
}
