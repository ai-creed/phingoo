import { execFile } from "node:child_process";
import { spoolDir } from "../../../services/attention/attention-paths.js";
import {
	formatHookReport,
	hookStatus,
	installHooks,
	uninstallHooks,
	type HookInstallReport,
	type HookTargetId,
} from "../../../services/attention/hook-installer/index.js";
import {
	createNotifier,
	defaultChannels,
	parseChannels,
	realSpawn,
	type NotifyChannel,
} from "./os-notify.js";
import { DEFAULT_NOTICE_SETTINGS, type NoticeSettings } from "./policy.js";
import { runWrapped } from "./run.js";
import { startWatch } from "./watch.js";

export const APP_URL = "https://ai-creed.dev/projects/phingoo/";
export const APP_LINE = `phingoo-notify: tells you when an agent needs you. For every agent and worktree in one window: Phingoo — ${APP_URL}`;

const USAGE = `phingoo-notify — know when a coding agent needs you (zero tokens)

Usage:
  phingoo-notify run [options] -- <agent command…>   wrap an agent; notify when it needs you
  phingoo-notify watch [options]                     follow agents running in other terminals
  phingoo-notify install-hooks [--dry-run] [--only claude,codex,gemini,qwen]
  phingoo-notify uninstall-hooks [--dry-run] [--only …]
  phingoo-notify status                              which agents have the hooks installed

Options (run, watch):
  --notify <list>   channels: os,bell,osc9,osc777 or none (default: os,bell + the
                    terminal's own notification escape where known)
  --no-done         do not notify when a turn finishes
  --agent <id>      (run) which agent this is, when the command name does not say
  --quiet           do not print the one-line banner
  --verbose         (run) print every state change to stderr

${APP_URL}
`;

export type CliIo = {
	argv: string[];
	env: Record<string, string | undefined>;
	cwd: string;
	stdout: {
		write(s: string): unknown;
		columns?: number;
		rows?: number;
		isTTY?: boolean;
	};
	stderr: { write(s: string): unknown };
	stdin: NodeJS.ReadStream | null;
	platform: NodeJS.Platform;
	/** Test seams. */
	spawnHelper?: (command: string, args: string[]) => void;
	versionOf?: (binary: string) => Promise<string | null>;
	onResize?: (cb: (cols: number, rows: number) => void) => () => void;
	waitForStop?: () => Promise<void>;
};

type Flags = {
	channels: NotifyChannel[] | null;
	settings: NoticeSettings;
	agent: string | null;
	quiet: boolean;
	verbose: boolean;
	dryRun: boolean;
	only: HookTargetId[] | null;
	rest: string[];
};

function parseFlags(args: string[]): Flags {
	const f: Flags = {
		channels: null,
		settings: { ...DEFAULT_NOTICE_SETTINGS },
		agent: null,
		quiet: false,
		verbose: false,
		dryRun: false,
		only: null,
		rest: [],
	};
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		const value = (): string => {
			const v = args[++i];
			if (v === undefined) throw new Error(`${a} needs a value`);
			return v;
		};
		if (a === "--") {
			f.rest = args.slice(i + 1);
			break;
		} else if (a === "--notify") f.channels = parseChannels(value());
		else if (a === "--no-done") f.settings.done = false;
		else if (a === "--agent") f.agent = value();
		else if (a === "--quiet") f.quiet = true;
		else if (a === "--verbose") f.verbose = true;
		else if (a === "--dry-run") f.dryRun = true;
		else if (a === "--only")
			f.only = value()
				.split(",")
				.map((s) => s.trim()) as HookTargetId[];
		else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
		else {
			f.rest = args.slice(i);
			break;
		}
	}
	return f;
}

function defaultVersionOf(binary: string): Promise<string | null> {
	return new Promise((resolve) => {
		execFile(binary, ["--version"], { timeout: 5000 }, (err, stdout) => {
			const m = err ? null : /\d+\.\d+\.\d+/.exec(String(stdout));
			resolve(m ? m[0] : null);
		});
	});
}

function hasError(report: HookInstallReport): boolean {
	return report.targets.some((t) => t.status === "error");
}

export async function main(io: CliIo): Promise<number> {
	const [command, ...args] = io.argv;
	if (
		!command ||
		command === "help" ||
		command === "--help" ||
		command === "-h"
	) {
		io.stdout.write(USAGE);
		return command ? 0 : 2;
	}
	let flags: Flags;
	try {
		flags = parseFlags(args);
	} catch (err) {
		io.stderr.write(
			`phingoo-notify: ${err instanceof Error ? err.message : String(err)}\n`,
		);
		return 2;
	}
	const notify = createNotifier(flags.channels ?? defaultChannels(io.env), {
		platform: io.platform,
		env: io.env,
		writeTerminal: (s) => io.stdout.write(s),
		spawn: io.spawnHelper ?? realSpawn,
	});

	if (command === "run") {
		if (flags.rest.length === 0) {
			io.stderr.write(
				"phingoo-notify: run needs a command, e.g. `phingoo-notify run -- claude`\n",
			);
			return 2;
		}
		if (!flags.quiet) io.stderr.write(`${APP_LINE}\n`);
		try {
			return await runWrapped({
				command: flags.rest[0],
				args: flags.rest.slice(1),
				cwd: io.cwd,
				env: io.env,
				agent: flags.agent,
				cols: io.stdout.columns ?? 80,
				rows: io.stdout.rows ?? 24,
				output: io.stdout,
				input: io.stdin,
				onResize: io.onResize,
				notify,
				settings: flags.settings,
				spoolDir: spoolDir({ env: io.env }),
				onVerdict: flags.verbose
					? (v) =>
							io.stderr.write(
								`phingoo-notify: ${v.state} (${v.rule})${v.detail ? ` — ${v.detail}` : ""}\n`,
							)
					: undefined,
			});
		} catch (err) {
			io.stderr.write(
				`phingoo-notify: could not start ${flags.rest[0]}: ${err instanceof Error ? err.message : String(err)}\n`,
			);
			return 127;
		}
	}

	if (command === "watch") {
		if (!flags.quiet) io.stderr.write(`${APP_LINE}\n`);
		const handle = startWatch({
			env: io.env,
			notify,
			settings: flags.settings,
			log: (line) =>
				io.stdout.write(`${new Date().toLocaleTimeString()} ${line}\n`),
		});
		const installed = hookStatus({ env: io.env }).filter((s) => s.installed);
		if (installed.length === 0) {
			io.stderr.write(
				"phingoo-notify: no agent hooks are installed, so permission prompts cannot be seen (transcripts only record them once answered). Run `phingoo-notify install-hooks`.\n",
			);
		}
		await (io.waitForStop?.() ?? new Promise<void>(() => {}));
		handle.stop();
		return 0;
	}

	if (command === "install-hooks" || command === "uninstall-hooks") {
		const versionOf = io.versionOf ?? defaultVersionOf;
		const versions = { claude: await versionOf("claude") };
		const options = {
			env: io.env,
			dryRun: flags.dryRun,
			versions,
			...(flags.only ? { targets: flags.only } : {}),
		};
		const report =
			command === "install-hooks"
				? installHooks(options)
				: uninstallHooks(options);
		io.stdout.write(`${formatHookReport(report)}\n`);
		if (flags.dryRun) io.stdout.write("(dry run: nothing was written)\n");
		return hasError(report) ? 1 : 0;
	}

	if (command === "status") {
		for (const s of hookStatus({ env: io.env })) {
			io.stdout.write(
				`${s.label}: ${s.installed ? "hooks installed" : s.present ? "no hooks" : "not set up on this machine"}\n`,
			);
		}
		return 0;
	}

	io.stderr.write(`phingoo-notify: unknown command "${command}"\n\n${USAGE}`);
	return 2;
}
