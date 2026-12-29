// `pnpm attention:eval <subcommand>`: local tooling for judging attention
// detection against recordings kept outside the repository.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { homedir } from "node:os";
import { parseArgs } from "node:util";

import { isInsideGitWorktree } from "../../services/attention/shadow/outside-git.js";
import { evaluateCorpus } from "./lib/evaluate.js";
import {
	CODEX_SKIPPED,
	FRESH_EVIDENCE_RULE,
	historyErrors,
	historyLabel,
	historyScore,
	historySplit,
} from "./lib/history.js";
import { liveInput } from "./lib/live.js";
import { preserveCorpus, verifyCorpus } from "./lib/preserve.js";
import { mergeReports, writeReport } from "./lib/report.js";
import { writeWhole } from "./lib/write-whole.js";

type Command = {
	usage: string;
	/** Resolves to the process exit code. */
	run(args: string[]): Promise<number>;
};

const preserve: Command = {
	usage: "preserve --repo <dir> --dest <dir> (--commit <rev> | --verify-only)",
	async run(args) {
		const { values } = parseArgs({
			args,
			options: {
				repo: { type: "string" },
				commit: { type: "string" },
				dest: { type: "string" },
				"verify-only": { type: "boolean", default: false },
			},
		});
		const { repo, commit, dest } = values;
		if (!repo || !dest || (!commit && !values["verify-only"])) {
			console.error(`usage: ${preserve.usage}`);
			return 1;
		}
		if (commit && !values["verify-only"]) {
			const manifest = await preserveCorpus({ repo, commit, dest });
			console.log(
				`${manifest.files.length} files from ${manifest.sourceCommit}`,
			);
		}
		const check = await verifyCorpus({ repo, dest });
		for (const kind of ["changed", "missing", "extra"] as const)
			for (const path of check[kind]) console.log(`${kind}: ${path}`);
		for (const path of check.insideGit)
			console.log(`inside a Git worktree: ${path}`);
		console.log(`verified: ${check.ok ? "ok" : "failed"}`);
		return check.ok ? 0 : 1;
	},
};

const replay: Command = {
	usage:
		"replay --corpus <dir> --out <dir> [--split corpus|heldout] [--cli claude|codex] [--recording-cpus <n>]",
	async run(args) {
		const { values } = parseArgs({
			args,
			options: {
				corpus: { type: "string" },
				out: { type: "string" },
				// The held-out recordings are opened only when named.
				split: { type: "string", default: "corpus" },
				cli: { type: "string" },
				"recording-cpus": { type: "string" },
			},
		});
		const { corpus, out, split, cli } = values;
		const cpus = values["recording-cpus"];
		const recordingCpus = cpus === undefined ? undefined : Number(cpus);
		if (
			!corpus ||
			!out ||
			(split !== "corpus" && split !== "heldout") ||
			(cli !== undefined && cli !== "claude" && cli !== "codex") ||
			(recordingCpus !== undefined && !(recordingCpus > 0))
		) {
			console.error(`usage: ${replay.usage}`);
			return 1;
		}
		refuseInsideGit(out);
		const input = await evaluateCorpus({
			corpus,
			split,
			provider: cli,
			recordingCpus,
		});
		await writeReport(out, input);
		console.log(join(out, "report.md"));
		return 0;
	},
};

const history: Command = {
	usage: [
		"history split [--home <dir>] --file <history-split.json> --seed <n> [--limit 200]",
		"history score [--home <dir>] --file <history-split.json> --out <dir> [--cli claude|codex] [--cache <dir>]",
		"history label --cli claude [--home <dir>] --file <history-split.json> --cache <dir> [--max 40] [--side evaluation|tuning]",
		"history errors [--home <dir>] --file <history-split.json> [--cli claude|codex] [--show-text]",
		`Note: ${FRESH_EVIDENCE_RULE}.`,
	].join("\n  "),
	async run([action, ...args]) {
		const { values } = parseArgs({
			args,
			options: {
				home: { type: "string", default: homedir() },
				file: { type: "string" },
				seed: { type: "string" },
				limit: { type: "string", default: "200" },
				out: { type: "string" },
				cli: { type: "string" },
				"show-text": { type: "boolean", default: false },
				cache: { type: "string" },
				max: { type: "string", default: "40" },
				side: { type: "string", default: "evaluation" },
			},
		});
		const { home, file, out, cli, cache, side } = values;
		const usage = () => {
			console.error(`usage: ${history.usage}`);
			return 1;
		};
		if (action === "label" && cli === "codex") {
			console.log(`codex labelling skipped: ${CODEX_SKIPPED}`);
			return 0;
		}
		if (!file || (cli !== undefined && cli !== "claude" && cli !== "codex")) {
			return usage();
		}
		if (action === "split") {
			const seed = Number(values.seed ?? "none");
			const limit = Number(values.limit);
			if (!Number.isInteger(seed) || !(Number.isInteger(limit) && limit > 0)) {
				return usage();
			}
			const { lines } = await historySplit({ home, file, seed, limit });
			console.log(lines.join("\n"));
			return 0;
		}
		if (action === "score" && out) {
			const { input, scores } = await historyScore({
				home,
				file,
				out,
				cli,
				cache,
			});
			for (const [key, n] of Object.entries(input.meta.counts)) {
				console.log(`${key}: ${n}`);
			}
			for (const r of scores) {
				if (r.score.missedCaseIds.length === 0) continue;
				const ids = r.score.missedCaseIds.join(", ");
				console.log(
					`${r.provider} ${r.capability} (${r.labelSource}) missed: ${ids}`,
				);
			}
			console.log(join(out, "report.md"));
			return 0;
		}
		if (action === "label" && cli === "claude" && cache) {
			const max = Number(values.max);
			if (
				!(Number.isInteger(max) && max > 0) ||
				(side !== "evaluation" && side !== "tuning")
			) {
				return usage();
			}
			const lines = await historyLabel({
				home,
				file,
				cache,
				max,
				side,
				spawn: (command, args, options) =>
					spawn(command, args, { ...options, stdio: "pipe" }),
				// The owner's choice for headless Claude sessions.
				model: "opus",
			});
			console.log(lines.join("\n"));
			return 0;
		}
		if (action === "errors") {
			const lines = await historyErrors({
				home,
				file,
				cli,
				showText: values["show-text"],
			});
			console.log(lines.join("\n"));
			return 0;
		}
		return usage();
	},
};

function refuseInsideGit(out: string): void {
	if (isInsideGitWorktree(out)) {
		throw new Error(`refusing to write a report inside a Git worktree: ${out}`);
	}
}

const live: Command = {
	usage: "live --capture <dir> --out <dir>",
	async run(args) {
		const { values } = parseArgs({
			args,
			options: { capture: { type: "string" }, out: { type: "string" } },
		});
		const { capture, out } = values;
		if (!capture || !out) {
			console.error(`usage: ${live.usage}`);
			return 1;
		}
		refuseInsideGit(out);
		await writeReport(out, liveInput(capture));
		console.log(join(out, "report.md"));
		return 0;
	},
};

const report: Command = {
	usage: "report --in <dir> --out <dir>",
	async run(args) {
		const { values } = parseArgs({
			args,
			options: { in: { type: "string" }, out: { type: "string" } },
		});
		const { in: from, out } = values;
		if (!from || !out) {
			console.error(`usage: ${report.usage}`);
			return 1;
		}
		refuseInsideGit(out);
		const { markdown, skipped } = mergeReports({ in: from, out });
		writeWhole(out, join(out, "report.md"), markdown);
		for (const s of skipped) console.log(`skipped ${s.folder}: ${s.reason}`);
		console.log(join(out, "report.md"));
		return 0;
	},
};

const commands: Record<string, Command> = {
	preserve,
	replay,
	history,
	live,
	report,
};

const [name = "", ...args] = process.argv.slice(2);
// `hasOwn`, so that a name like `toString` is unknown too.
if (Object.hasOwn(commands, name)) {
	try {
		process.exitCode = await commands[name].run(args);
	} catch (error) {
		console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	}
} else {
	console.error(
		[
			"usage: pnpm attention:eval <subcommand>",
			...Object.values(commands).map((command) => `  ${command.usage}`),
		].join("\n"),
	);
	process.exitCode = 1;
}
