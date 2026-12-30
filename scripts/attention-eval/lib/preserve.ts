import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";

import { isFileInsideGitWorktree } from "../../../services/attention/shadow/outside-git.js";
import { writeWhole } from "./write-whole.js";

const SOURCE_DIR = "benchmarks/attention";
const RECORDING_DIRS = ["corpus", "heldout"];
const ROOTS = [...RECORDING_DIRS, "split.json"];
const MANIFEST = "manifest.json";

export type CorpusManifest = {
	sourceCommit: string;
	cliVersions: Record<string, string[]>;
	files: { path: string; blob: string; sha256: string; bytes: number }[];
};

export type CorpusCheck = {
	ok: boolean;
	changed: string[];
	missing: string[];
	extra: string[];
	insideGit: string[];
};

type Entry = { path: string; blob: string };

async function git(repo: string, args: string[]): Promise<string> {
	const { stdout } = await promisify(execFile)("git", args, {
		cwd: repo,
		maxBuffer: 64 * 1024 * 1024,
	});
	return stdout;
}

async function inventory(repo: string, commit: string): Promise<Entry[]> {
	const listing = await git(repo, [
		"ls-tree",
		"-r",
		"-z",
		commit,
		"--",
		...ROOTS.map((root) => `${SOURCE_DIR}/${root}`),
	]);
	const entries = listing
		.split("\0")
		.filter(Boolean)
		.map((line) => {
			const tab = line.indexOf("\t");
			return {
				path: line.slice(tab + 1 + SOURCE_DIR.length + 1),
				blob: line.slice(0, tab).split(" ")[2],
			};
		});
	if (entries.length === 0)
		throw new Error(`${commit} holds no recordings under ${SOURCE_DIR}`);
	return entries;
}

/** Yields each blob's bytes in the order asked, from a single Git process. */
async function* readBlobs(
	repo: string,
	blobs: string[],
): AsyncGenerator<Buffer> {
	const child = spawn("git", ["cat-file", "--batch"], {
		cwd: repo,
		stdio: ["pipe", "pipe", "inherit"],
	});
	const closed = once(child, "close");
	// The reader below reports an early exit; the broken pipe adds nothing.
	child.stdin.on("error", () => {});
	child.stdin.end(blobs.map((blob) => `${blob}\n`).join(""));

	const chunks = child.stdout[Symbol.asyncIterator]();
	let buffered: Buffer = Buffer.alloc(0);
	async function fill(length: number): Promise<void> {
		if (buffered.length >= length) return;
		const parts = [buffered];
		let total = buffered.length;
		while (total < length) {
			const next = await chunks.next();
			if (next.done) throw new Error("git cat-file ended early");
			parts.push(next.value as Buffer);
			total += (next.value as Buffer).length;
		}
		buffered = Buffer.concat(parts, total);
	}

	try {
		for (const blob of blobs) {
			let newline = buffered.indexOf("\n");
			while (newline < 0) {
				await fill(buffered.length + 1);
				newline = buffered.indexOf("\n");
			}
			const header = buffered.toString("utf8", 0, newline);
			const [, type, size] = header.split(" ");
			if (type !== "blob") throw new Error(`cannot read ${blob}: ${header}`);
			const end = newline + 1 + Number(size);
			await fill(end + 1);
			const content = buffered.subarray(newline + 1, end);
			buffered = buffered.subarray(end + 1);
			yield content;
		}
		const [code] = await closed;
		if (code !== 0) throw new Error(`git cat-file exited with ${code}`);
	} finally {
		child.kill();
	}
}

function cliVersionsOf(paths: string[]): Record<string, string[]> {
	const versions = new Map<string, Set<string>>();
	for (const path of paths) {
		const [root, cli, version, file] = path.split("/");
		if (!RECORDING_DIRS.includes(root) || file === undefined) continue;
		versions.set(cli, (versions.get(cli) ?? new Set()).add(version));
	}
	return Object.fromEntries(
		[...versions]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([cli, set]) => [cli, [...set].sort()]),
	);
}

async function exists(path: string): Promise<boolean> {
	return stat(path).then(
		() => true,
		(error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return false;
			throw error;
		},
	);
}

/** The files of a copy that a link would put, or has put, into a worktree. */
function insideGit(dest: string, entries: readonly Entry[]): string[] {
	return [MANIFEST, ...entries.map((entry) => entry.path)]
		.filter((path) => isFileInsideGitWorktree(join(dest, path)))
		.sort();
}

export async function preserveCorpus(o: {
	repo: string;
	commit: string;
	dest: string;
}): Promise<CorpusManifest> {
	if (isFileInsideGitWorktree(join(o.dest, MANIFEST)))
		throw new Error(`refusing to copy inside a Git worktree: ${o.dest}`);
	if (await exists(join(o.dest, MANIFEST)))
		throw new Error(`${o.dest} already holds a copy; use --verify-only`);

	const sourceCommit = (
		await git(o.repo, ["rev-parse", "--verify", `${o.commit}^{commit}`])
	).trim();
	const entries = await inventory(o.repo, sourceCommit);
	const [inside] = insideGit(o.dest, entries);
	if (inside !== undefined)
		throw new Error(
			`refusing to copy inside a Git worktree: ${join(o.dest, inside)}`,
		);
	for (const { path, blob } of entries) {
		const target = join(o.dest, path);
		if ((await exists(target)) && blobHash(await readFile(target)) !== blob)
			throw new Error(`refusing to overwrite ${target}: its content differs`);
	}

	const files: CorpusManifest["files"] = [];
	const contents = readBlobs(
		o.repo,
		entries.map((entry) => entry.blob),
	);
	for await (const content of contents) {
		const { path, blob } = entries[files.length];
		const target = join(o.dest, path);
		// Half a file would look like the user's own to the next run.
		writeWhole(o.dest, target, content);
		files.push({
			path,
			blob,
			sha256: createHash("sha256").update(content).digest("hex"),
			bytes: content.length,
		});
	}

	const manifest: CorpusManifest = {
		sourceCommit,
		cliVersions: cliVersionsOf(files.map((file) => file.path)),
		files,
	};
	// Written last: a folder without one is an unfinished copy and can be redone.
	writeWhole(
		o.dest,
		join(o.dest, MANIFEST),
		`${JSON.stringify(manifest, null, "\t")}\n`,
	);
	return manifest;
}

function blobHash(content: Buffer): string {
	return createHash("sha1")
		.update(`blob ${content.length}\0`)
		.update(content)
		.digest("hex");
}

/** Only the recording folders: results kept beside them are not extras. */
async function copiedPaths(dest: string): Promise<string[]> {
	const paths: string[] = [];
	for (const root of RECORDING_DIRS) {
		if (!(await exists(join(dest, root)))) continue;
		const found = await readdir(join(dest, root), {
			recursive: true,
			withFileTypes: true,
		});
		for (const item of found)
			if (!item.isDirectory())
				paths.push(
					relative(dest, join(item.parentPath, item.name)).split(sep).join("/"),
				);
	}
	return paths;
}

export async function verifyCorpus(o: {
	repo: string;
	dest: string;
}): Promise<CorpusCheck> {
	const manifest = JSON.parse(
		await readFile(join(o.dest, MANIFEST), "utf8"),
	) as CorpusManifest;
	const entries = await inventory(o.repo, manifest.sourceCommit);

	const changed: string[] = [];
	const missing: string[] = [];
	for (const { path, blob } of entries) {
		const target = join(o.dest, path);
		if (!(await exists(target))) missing.push(path);
		else if (blobHash(await readFile(target)) !== blob) changed.push(path);
	}
	const expected = new Set(entries.map((entry) => entry.path));
	const extra = (await copiedPaths(o.dest)).filter(
		(path) => !expected.has(path),
	);

	const inside = insideGit(o.dest, entries);

	return {
		ok: [changed, missing, extra, inside].every((paths) => paths.length === 0),
		changed: changed.sort(),
		missing: missing.sort(),
		extra: extra.sort(),
		insideGit: inside,
	};
}
