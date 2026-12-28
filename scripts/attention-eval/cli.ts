// `pnpm attention:eval <subcommand>`: local tooling for judging attention
// detection against recordings kept outside the repository.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { isInsideGitWorktree } from "../../services/attention/shadow/outside-git.js";
import { evaluateCorpus } from "./lib/evaluate.js";
import { preserveCorpus, verifyCorpus } from "./lib/preserve.js";
import { buildReport } from "./lib/report.js";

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
		if (isInsideGitWorktree(out)) {
			throw new Error(
				`refusing to write a report inside a Git worktree: ${out}`,
			);
		}
		const input = await evaluateCorpus({
			corpus,
			split,
			provider: cli,
			recordingCpus,
		});
		const { scores, markdown } = buildReport(input);
		const { rows: _unjudged, ...rest } = input;
		await mkdir(out, { recursive: true });
		await writeFile(
			join(out, "report.json"),
			`${JSON.stringify({ ...rest, scores }, null, "\t")}\n`,
		);
		await writeFile(join(out, "report.md"), markdown);
		console.log(join(out, "report.md"));
		return 0;
	},
};

const commands: Record<string, Command> = { preserve, replay };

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
