// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { corpusRoot, storeSession } from "./make-session";
import {
	preserveCorpus,
	verifyCorpus,
} from "../../../../scripts/attention-eval/lib/preserve";

/** Which write from now on stops halfway, as if the process had been killed. */
let cutOffWrite = 0;

vi.mock("node:fs", async (original) => {
	const real = await original<typeof import("node:fs")>();
	const writeFileSync = (path: string, content: string | Buffer) => {
		if (cutOffWrite === 0 || --cutOffWrite > 0)
			return real.writeFileSync(path, content);
		real.writeFileSync(path, content.slice(0, content.length / 2));
		throw new Error("cut off");
	};
	return { ...real, writeFileSync };
});

const SOURCE = {
	"corpus/claude/9.9.9/s1/meta.json": '{"cli":"claude"}\n',
	// Larger than a pipe buffer, with bytes that are not text, so a copy that
	// decodes or splits on newlines cannot pass.
	"corpus/claude/9.9.9/s1/session.cast": Buffer.alloc(
		300_000,
		"\u0000\n\u001b",
	),
	"heldout/codex/8.8.8/s2/meta.json": "",
	"split.json": '{"heldoutRepoShare":0.25}\n',
};

let repo: string;
let commit: string;
let dest: string;

function git(...args: string[]): string {
	return execFileSync("git", args, {
		cwd: repo,
		encoding: "utf8",
		env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
	}).trim();
}

function write(root: string, path: string, content: string | Buffer): void {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), content);
}

beforeEach(() => {
	repo = mkdtempSync(join(tmpdir(), "repo-"));
	dest = join(mkdtempSync(join(tmpdir(), "dest-")), "corpus-copy");
	const base = "benchmarks/attention";
	for (const [path, content] of Object.entries(SOURCE))
		write(repo, `${base}/${path}`, content);
	write(repo, `${base}/page/index.html`, "<p></p>");
	git("init", "-q");
	git("add", ".");
	git(
		"-c",
		"user.name=t",
		"-c",
		"user.email=t@example.com",
		"-c",
		"commit.gpgsign=false",
		"commit",
		"-qm",
		"recordings",
	);
	commit = git("rev-parse", "HEAD");
});

describe("preserveCorpus", () => {
	it("copies every inventoried file", async () => {
		const m = await preserveCorpus({ repo, commit, dest });
		expect(m.files.map((f) => f.path).sort()).toEqual(Object.keys(SOURCE));
		expect(m.sourceCommit).toBe(commit);
		expect(m.cliVersions).toEqual({ claude: ["9.9.9"], codex: ["8.8.8"] });
		for (const [path, content] of Object.entries(SOURCE))
			expect(
				readFileSync(join(dest, path)).equals(Buffer.from(content)),
				path,
			).toBe(true);
		expect(
			JSON.parse(readFileSync(join(dest, "manifest.json"), "utf8")),
		).toEqual(m);
		expect(await verifyCorpus({ repo, dest })).toEqual({
			ok: true,
			changed: [],
			missing: [],
			extra: [],
			insideGit: [],
		});
	});

	it("records the full commit id when given a short one", async () => {
		const m = await preserveCorpus({ repo, commit: commit.slice(0, 8), dest });
		expect(m.sourceCommit).toBe(commit);
	});

	it("refuses a destination inside a Git worktree", async () => {
		await expect(
			preserveCorpus({ repo, commit, dest: join(repo, "x") }),
		).rejects.toThrow(/inside a Git worktree/);
		expect(existsSync(join(repo, "x"))).toBe(false);
	});

	it("leaves a finished copy alone", async () => {
		await preserveCorpus({ repo, commit, dest });
		writeFileSync(join(dest, "split.json"), "edited");
		await expect(preserveCorpus({ repo, commit, dest })).rejects.toThrow(
			/already holds a copy/,
		);
		expect(readFileSync(join(dest, "split.json"), "utf8")).toBe("edited");
	});

	it.each([1, 2, 3, 4, 5])(
		"a copy cut off in write %i holds only whole files and can be redone",
		async (nth) => {
			cutOffWrite = nth;
			await expect(preserveCorpus({ repo, commit, dest })).rejects.toThrow(
				"cut off",
			);
			for (const [path, content] of Object.entries(SOURCE)) {
				if (!existsSync(join(dest, path))) continue;
				expect(
					readFileSync(join(dest, path)).equals(Buffer.from(content)),
					path,
				).toBe(true);
			}
			expect(existsSync(join(dest, "manifest.json"))).toBe(false);

			await preserveCorpus({ repo, commit, dest });
			expect((await verifyCorpus({ repo, dest })).ok).toBe(true);
			expect(readdirSync(dest).sort()).toEqual([
				"corpus",
				"heldout",
				"manifest.json",
				"split.json",
			]);
		},
	);

	it.each(["split.json", "heldout/codex/8.8.8/s2/meta.json"])(
		"refuses, before it writes anything, to replace another %s",
		async (path) => {
			write(dest, path, "the user's own");
			await expect(preserveCorpus({ repo, commit, dest })).rejects.toThrow(
				join(dest, path),
			);
			expect(readFileSync(join(dest, path), "utf8")).toBe("the user's own");
			expect(readdirSync(dest)).toEqual([path.split("/")[0]]);
		},
	);

	it("touches no file that lies beside its own", async () => {
		const beside = [
			"split.json.partial",
			"manifest.json.partial",
			"corpus/claude/9.9.9/s1/meta.json.partial",
		];
		for (const path of beside) write(dest, path, "the user's own");

		await preserveCorpus({ repo, commit, dest });

		for (const path of beside)
			expect(readFileSync(join(dest, path), "utf8"), path).toBe(
				"the user's own",
			);
		expect(readdirSync(dest).sort()).toEqual([
			"corpus",
			"heldout",
			"manifest.json",
			"manifest.json.partial",
			"split.json",
			"split.json.partial",
		]);
		expect(await verifyCorpus({ repo, dest })).toEqual({
			ok: false,
			changed: [],
			missing: [],
			extra: ["corpus/claude/9.9.9/s1/meta.json.partial"],
			insideGit: [],
		});
	});

	it("refuses a commit with no recordings", async () => {
		git("rm", "-rq", "benchmarks");
		git(
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@example.com",
			"-c",
			"commit.gpgsign=false",
			"commit",
			"-qm",
			"empty",
		);
		await expect(
			preserveCorpus({ repo, commit: "HEAD", dest }),
		).rejects.toThrow(/no recordings/);
		expect(existsSync(join(dest, "manifest.json"))).toBe(false);
	});
});

describe("verifyCorpus", () => {
	it("verification names a changed, a missing and an extra file", async () => {
		await preserveCorpus({ repo, commit, dest });
		writeFileSync(join(dest, "split.json"), "edited");
		rmSync(join(dest, "heldout/codex/8.8.8/s2/meta.json"));
		write(dest, "corpus/new.txt", "new");
		expect(await verifyCorpus({ repo, dest })).toEqual({
			ok: false,
			changed: ["split.json"],
			missing: ["heldout/codex/8.8.8/s2/meta.json"],
			extra: ["corpus/new.txt"],
			insideGit: [],
		});
	});

	it("ignores files kept beside the recordings", async () => {
		await preserveCorpus({ repo, commit, dest });
		write(dest, "reports/run.json", "{}");
		expect((await verifyCorpus({ repo, dest })).ok).toBe(true);
	});
});

describe("a copy with links in it", () => {
	const all = (dir: string) => readdirSync(dir, { recursive: true }).sort();

	function link(path: string, target: string): void {
		mkdirSync(dirname(join(dest, path)), { recursive: true });
		symlinkSync(target, join(dest, path));
	}

	const PLACES = [
		...["corpus", "corpus/claude", "corpus/claude/9.9.9/s1", "heldout"],
		...["corpus/claude/9.9.9/s1/session.cast", "split.json", "manifest.json"],
	];

	it.each(
		PLACES.flatMap((path) =>
			["there", "still to be made", "behind another link"].map(
				(how) => [path, how] as const,
			),
		),
	)(
		"is refused before anything is written if its %s leads into a worktree (%s)",
		async (path, how) => {
			const target = join(repo, "linked");
			if (how === "there") {
				if (/\.\w+$/.test(path)) writeFileSync(target, "tracked");
				else mkdirSync(target);
			}
			if (how === "behind another link") {
				symlinkSync(target, join(dest, "../hop"));
				link(path, join(dest, "../hop"));
			} else link(path, target);
			const before = [all(repo), all(dest)];

			await expect(preserveCorpus({ repo, commit, dest })).rejects.toThrow(
				/inside a Git worktree/,
			);

			expect([all(repo), all(dest)]).toEqual(before);
			if (how === "there" && /\.\w+$/.test(path))
				expect(readFileSync(target, "utf8")).toBe("tracked");
		},
	);

	it("is refused if a folder in a worktree holds links that lead out", async () => {
		const session = join(repo, "linked");
		mkdirSync(session);
		link("corpus/claude/9.9.9/s1", session);
		for (const name of ["meta.json", "session.cast"])
			symlinkSync(join(dest, "../away", name), join(session, name));
		const before = [all(repo), all(dest)];

		await expect(preserveCorpus({ repo, commit, dest })).rejects.toThrow(
			/inside a Git worktree/,
		);

		expect([all(repo), all(dest)]).toEqual(before);
	});

	it("may keep its recordings in a folder outside Git", async () => {
		const elsewhere = join(dest, "../elsewhere");
		mkdirSync(elsewhere);
		link("corpus", elsewhere);
		await preserveCorpus({ repo, commit, dest });
		expect(readdirSync(join(elsewhere, "claude/9.9.9/s1"))).toHaveLength(2);
		expect((await verifyCorpus({ repo, dest })).ok).toBe(true);
	});

	it("is not in order once a part of it lies in a worktree", async () => {
		await preserveCorpus({ repo, commit, dest });
		renameSync(join(dest, "corpus"), join(repo, "moved"));
		link("corpus", join(repo, "moved"));
		expect(await verifyCorpus({ repo, dest })).toEqual({
			ok: false,
			changed: [],
			missing: [],
			extra: [],
			insideGit: Object.keys(SOURCE).filter((path) =>
				path.startsWith("corpus/"),
			),
		});
		mkdirSync(join(dest, ".git"));
		expect((await verifyCorpus({ repo, dest })).insideGit).toEqual(
			[...Object.keys(SOURCE), "manifest.json"].sort(),
		);
	});
});

describe("attention-eval command", () => {
	const root = resolve(__dirname, "../../../..");

	function run(...args: string[]) {
		return spawnSync(
			process.execPath,
			[
				join(root, "node_modules/tsx/dist/cli.mjs"),
				"--tsconfig",
				join(root, "scripts/tsconfig.tsx.json"),
				join(root, "scripts/attention-eval/cli.ts"),
				...args,
			],
			{ encoding: "utf8" },
		);
	}

	it("prints usage and fails on an unknown subcommand", () => {
		const result = run("nonsense");
		expect(result.status).toBe(1);
		expect(result.stderr).toContain("preserve --repo");
	});

	it("preserves, then fails a verify-only run over an edited file", () => {
		const args = ["preserve", "--repo", repo, "--dest", dest];
		const first = run(...args, "--commit", commit);
		expect(first.stdout).toContain("4 files");
		expect(first.stdout).toContain("verified: ok");
		expect(first.status).toBe(0);

		writeFileSync(join(dest, "split.json"), "edited");
		const second = run(...args, "--verify-only");
		expect(second.stdout).toContain("changed: split.json");
		expect(second.status).toBe(1);
	});

	it("replays into a folder outside Git, and only there", () => {
		const corpus = corpusRoot();
		storeSession(corpus);
		const replay = (out: string) =>
			run("replay", "--corpus", corpus, "--cli", "claude", "--out", out);

		const refused = replay(join(root, "reports"));
		expect(refused.status).toBe(1);
		expect(refused.stderr).toContain("inside a Git worktree");

		const out = join(corpus, "reports");
		expect(replay(out).status).toBe(0);
		expect(readFileSync(join(out, "report.md"), "utf8")).toContain(
			"| claude |",
		);
		expect(
			JSON.parse(readFileSync(join(out, "report.json"), "utf8")).scores.length,
		).toBeGreaterThan(0);
	});
});
