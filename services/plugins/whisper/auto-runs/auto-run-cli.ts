import { execFile as nodeExecFile } from "node:child_process";
import { homedir } from "node:os";
import type { z } from "zod";
import {
	type AutoRun,
	type AutoRunEntry,
	AutoRunListSchema,
	type AutoRunShow,
	AutoRunShowSchema,
	AutoRunTurnPageSchema,
} from "../../../../shared/models/auto-run.js";
import type { PluginCommandLogger } from "../../../diagnostics/plugin-command-logger.js";
import type { ResolvedBinary } from "../../binary-resolver.js";
import { adaptResolvedExec } from "../../exec-resolved-binary.js";

export type AutoRunRead<T> =
	| { ok: true; data: T }
	| { ok: false; reason: "failed" | "too-old"; message: string };

/** Asked once whisper is found, which can take a while: a read whose answer nobody waits for any more runs no command. */
type Wanted = () => boolean;

export type AutoRunCli = {
	list(wanted?: Wanted): Promise<AutoRunRead<AutoRun[]>>;
	show(runId: string, wanted?: Wanted): Promise<AutoRunRead<AutoRunShow>>;
	turn(
		runId: string,
		turnId: string,
		before: string | null,
		wanted?: Wanted,
	): Promise<
		AutoRunRead<{ entries: AutoRunEntry[]; nextCursor: string | null }>
	>;
	/** Ends the command that is running, which would outlive the app. */
	stop(): void;
};

type Failure = Extract<AutoRunRead<never>, { ok: false }>;
type Execution = {
	exitCode: number | null;
	stderr: string;
} & ({ ok: true; stdout: string } | { ok: false; message: string });

const failed = (message: string): Failure => ({
	ok: false,
	reason: "failed",
	message,
});

const always = () => true;
const NOT_WANTED = failed("the answer is no longer needed");

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function check<S extends z.ZodType>(
	schema: S,
	value: unknown,
): AutoRunRead<z.output<S>> {
	const parsed = schema.safeParse(value);
	if (parsed.success) return { ok: true, data: parsed.data };
	const version = isObject(value) ? value.schemaVersion : undefined;
	return failed(
		typeof version === "number" && version !== 1
			? `whisper printed schemaVersion ${version}; this app reads version 1`
			: "whisper's output does not have the expected shape",
	);
}

export function createAutoRunCli(options: {
	getBinary: () => Promise<ResolvedBinary | null>;
	stateRoot: string;
	audit: Pick<PluginCommandLogger, "append">;
	execFileImpl?: typeof nodeExecFile;
	timeoutMs?: number;
}): AutoRunCli {
	const execFile = options.execFileImpl ?? nodeExecFile;
	const timeoutMs = options.timeoutMs ?? 30_000;
	const cwd = homedir();
	const stopped = new AbortController();

	async function execute(
		binary: ResolvedBinary | null,
		argv: string[],
	): Promise<Execution> {
		if (binary === null) {
			const message = "whisper binary not found";
			return { ok: false, exitCode: null, stderr: message, message };
		}
		const exec = adaptResolvedExec(binary.command, [
			...binary.prefixArgs,
			...argv,
		]);
		return new Promise((resolve) => {
			execFile(
				exec.command,
				exec.args,
				{
					cwd,
					env: {
						...process.env,
						AI_WHISPER_STATE_ROOT: options.stateRoot,
					},
					timeout: timeoutMs,
					signal: stopped.signal,
					maxBuffer: 64 * 1024 * 1024,
				},
				(error, stdout, stderr) => {
					const said = String(stderr).trim();
					if (!error) {
						resolve({
							ok: true,
							exitCode: 0,
							stderr: said,
							stdout: String(stdout),
						});
						return;
					}
					const exitCode = typeof error.code === "number" ? error.code : null;
					let message = said;
					if (error.killed) {
						message = `whisper did not answer within ${timeoutMs / 1000} s`;
					} else if (!message) {
						message =
							exitCode === null
								? `could not run whisper: ${error.message}`
								: `whisper exited with code ${exitCode}`;
					}
					resolve({ ok: false, exitCode, stderr: said, message });
				},
			);
		});
	}

	async function read<T>(
		argv: string[],
		wanted: Wanted,
		decode: (output: unknown) => AutoRunRead<T>,
	): Promise<AutoRunRead<T>> {
		const startedAt = Date.now();
		let execution: Execution;
		try {
			const binary = await options.getBinary();
			if (!wanted()) return NOT_WANTED;
			execution = await execute(binary, argv);
		} catch (e) {
			if (!wanted()) return NOT_WANTED;
			const message = `could not run whisper: ${e instanceof Error ? e.message : String(e)}`;
			execution = { ok: false, exitCode: null, stderr: message, message };
		}

		let result: AutoRunRead<T>;
		if (!execution.ok) {
			result = failed(execution.message);
		} else {
			try {
				result = decode(JSON.parse(execution.stdout));
			} catch {
				result = failed("whisper's output is not JSON");
			}
		}

		// Successful polls would push the operator's commands out of the capped log,
		// and a command ended by stop() has not failed.
		if (!result.ok && !stopped.signal.aborted) {
			options.audit.append({
				ts: startedAt,
				plugin: "whisper",
				argv,
				cwd,
				exitCode: execution.exitCode,
				durationMs: Date.now() - startedAt,
				stderrSample: (execution.stderr || result.message).slice(0, 500),
			});
		}
		return result;
	}

	return {
		list(wanted = always) {
			const argv = ["auto-run", "list", "--json", "--live"];
			return read(argv, wanted, (output) => {
				// Checked before the schema so that an older list reads as too old.
				if (isObject(output) && !isObject(output.filter)) {
					return {
						ok: false,
						reason: "too-old",
						message: "Auto-runs need a newer whisper",
					};
				}
				const list = check(AutoRunListSchema, output);
				return list.ok ? { ok: true, data: list.data.runs } : list;
			});
		},
		show(runId, wanted = always) {
			const argv = ["auto-run", "show", runId, "--json"];
			return read(argv, wanted, (output) => check(AutoRunShowSchema, output));
		},
		turn(runId, turnId, before, wanted = always) {
			const argv = [
				"auto-run",
				"show",
				runId,
				"--turn",
				turnId,
				...(before === null ? [] : ["--before", before]),
				"--limit",
				"50",
				"--json",
			];
			return read(argv, wanted, (output) => {
				const page = check(AutoRunTurnPageSchema, output);
				if (!page.ok) return page;
				const { entries, nextCursor } = page.data;
				return { ok: true, data: { entries, nextCursor } };
			});
		},
		stop: () => stopped.abort(),
	};
}
