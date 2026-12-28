// `pnpm attention:eval <subcommand>`: local tooling for judging attention
// detection against recordings kept outside the repository.
import { parseArgs } from "node:util";

import { preserveCorpus, verifyCorpus } from "./lib/preserve.js";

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

const commands: Record<string, Command> = { preserve };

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
