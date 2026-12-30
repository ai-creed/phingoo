// @vitest-environment node
import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

import { writeFailures } from "../../../../scripts/attention-eval/lib/label-cache";
import { historySplit } from "../../../../scripts/attention-eval/lib/history";
import { writeWhole } from "../../../../scripts/attention-eval/lib/write-whole";
import { claudeText, uuid, write } from "./make-home";

/** Invented places: a worktree at `repo` and a folder without one at `free`. */
function makePlaces(): string {
	const root = mkdtempSync(join(realpathSync(tmpdir()), "ww-"));
	for (const place of ["repo", "free"]) {
		mkdirSync(join(root, place, "sub/deep"), { recursive: true });
		writeFileSync(join(root, place, "file"), "old");
	}
	mkdirSync(join(root, "repo/.git"));
	symlinkSync("../free/sub", join(root, "repo/exit"));
	symlinkSync("../repo/sub", join(root, "free/entry"));
	symlinkSync("sub/deep", join(root, "free/inner"));
	return root;
}

/** Every name in the worktree, with what a file holds; no link is followed. */
function worktree(root: string, folder = "repo"): string[] {
	return readdirSync(join(root, folder), { withFileTypes: true })
		.sort((a, b) => a.name.localeCompare(b.name))
		.flatMap((entry) => {
			const path = join(folder, entry.name);
			if (entry.isDirectory()) return [path, ...worktree(root, path)];
			const text = entry.isFile() ? readFileSync(join(root, path), "utf8") : "";
			return [`${path}: ${text}`];
		});
}

/**
 * Folders as a caller may name them. The system follows a link before a `..`
 * and `join` takes both away as text: whether each of them ends in the worktree.
 */
const FOLDERS: [string, { system: boolean; text: boolean }][] = [
	["free/sub", { system: false, text: false }],
	["free/new/deeper", { system: false, text: false }],
	["free/inner", { system: false, text: false }],
	["free/inner/../../sub", { system: false, text: false }],
	["repo/exit", { system: false, text: false }],
	["repo/exit/new", { system: false, text: false }],
	["repo/exit/..", { system: false, text: true }],
	["free/entry/..", { system: true, text: false }],
	["free/entry", { system: true, text: true }],
	["free/entry/new", { system: true, text: true }],
	["repo/sub", { system: true, text: true }],
	["repo/new", { system: true, text: true }],
	["free/sub/../../repo", { system: true, text: true }],
];

/** What the file's name may be a link to, and whether that is in the worktree. */
const NAMES: [string | null, boolean][] = [
	[null, false],
	["free/file", false],
	["free/absent", false],
	["repo/file", true],
	["repo/absent", true],
	["free/entry/absent", true],
];

type Writer = {
	name: string;
	by: "system" | "text";
	write: (folder: string, root: string) => unknown;
};
const WRITERS: Record<string, Writer> = {
	"a whole file": {
		name: "x.json",
		by: "system",
		write: (folder, root) =>
			writeWhole(join(root, "free"), `${folder}/x.json`, "new"),
	},
	"a label cache": {
		name: "failures.json",
		by: "text",
		write: (folder) =>
			writeFailures(folder, { new: { reason: "", tokens: 1 } }),
	},
	"a split": {
		name: "split.json",
		by: "system",
		write: (folder, root) => {
			const home = join(root, "free/home");
			const log = join(home, ".claude/projects/p", `${uuid(1)}.jsonl`);
			write(log, claudeText(uuid(1), [{ reply: "Done." }]), Date.UTC(2020, 1));
			return historySplit({ home, file: `${folder}/split.json`, seed: 1 });
		},
	},
};

describe("a file that is to lie outside Git", () => {
	it.each(
		Object.keys(WRITERS).flatMap((writer) =>
			FOLDERS.map(([folder, inGit]) => [writer, folder, inGit] as const),
		),
	)("%s is not put into a worktree by way of %s", async (...given) => {
		const [writer, folder, folderInGit] = given;
		const { name, by, write } = WRITERS[writer]!;
		for (const [target, nameInGit] of NAMES) {
			const root = makePlaces();
			const at = `${root}/${folder}`;
			const file = by === "text" ? join(at, name) : `${at}/${name}`;
			if (target !== null) {
				mkdirSync(dirname(file), { recursive: true });
				symlinkSync(join(root, target), file);
			}
			const before = worktree(root);

			const error = await (async () => write(at, root))().then(
				() => "",
				(thrown: Error) => thrown.message,
			);

			expect(worktree(root), file).toEqual(before);
			if (writer === "a split" && target !== null) {
				expect(error, file).toMatch(/inside a Git worktree|already exists/);
			} else if (folderInGit[by] || nameInGit) {
				expect(error, file).toMatch(/inside a Git worktree/);
			} else {
				expect(error, file).toBe("");
				expect(lstatSync(file).isFile(), file).toBe(true);
			}
			expect(readFileSync(join(root, "free/file"), "utf8")).toBe("old");
		}
	});

	it("is not written beside the others of a folder in a worktree", () => {
		const root = makePlaces();
		for (const folder of ["repo", "free/entry"]) {
			const before = worktree(root);
			expect(() =>
				writeWhole(join(root, folder), join(root, "free/x"), "new"),
			).toThrow(/inside a Git worktree/);
			expect(worktree(root)).toEqual(before);
		}
	});
});
