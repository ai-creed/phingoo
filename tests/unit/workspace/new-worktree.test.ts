import { existsSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "../helpers/app-hooks";
import { backend } from "../helpers/fake-desktop";
import { git, makeRepository, useRealGit } from "../helpers/real-git";
import {
	dormantWorkspace,
	savedWithTerminals,
} from "../helpers/saved-workspace";

let real: ReturnType<typeof useRealGit>;
/** The main folders of three repositories. */
let b: string, x: string, z: string;
/** The linked worktree of `b`. */
let f: string;
let link: string;
let B: string, X: string;

beforeEach(async () => {
	backend.reset();
	real = useRealGit();
	[b, x, z, f, link] = ["b", "x", "z", "f", "link"].map((name) =>
		join(real.dir, name),
	);
	makeRepository(b, f);
	makeRepository(x);
	makeRepository(z);
	[B, X] = [await real.workspaceAt(b), await real.workspaceAt(x)];
});
afterEach(() => real.clean());

const linkTo = (target: string) => {
	rmSync(link, { force: true });
	symlinkSync(target, link);
};
const savedAt = (id: string, root: string, ids: string[]) => {
	const saved = savedWithTerminals(id, root, ids, ids[0]);
	saved.repoId = saved.snapshot.repoId = id.replace("workspace:", "");
	return dormantWorkspace(saved);
};
/** B is on the screen. */
const startAt = async (root: string) => {
	const app = renderApp([savedAt(B, root, [b, f])]);
	await app.header(B);
	return app;
};

/** All that a new worktree, or a check for one, could change in a repository. */
const stateOf = (main: string) => ({
	branches: git(main, "branch", "--list"),
	worktrees: git(main, "worktree", "list"),
	config: git(main, "config", "--local", "--list"),
	hasFolder: existsSync(join(main, ".worktrees")),
});
const refusalAt = (root: string) =>
	`The folder of this workspace, "${root}", leads to another repository now. Nothing was made or changed there.`;

describe("a new worktree", () => {
	it("is made in the repository of the workspace", async () => {
		const app = await startAt(b);

		await app.createWorktree("new");

		expect(app.failures).toEqual([]);
		expect(app.session(B, join(b, ".worktrees", "new"))).toBeDefined();
		expect(stateOf(b).branches).toContain("new");
	});

	describe("for a workspace whose linked worktree is away, while a link leads to its repository", () => {
		/** X is at `link`, which leads to `b` when X is opened or refreshed. */
		const lendTheLink = async (isLoaded: boolean) => {
			linkTo(x);
			const app = renderApp([savedAt(B, f, [b, f]), savedAt(X, link, [x])]);
			await app.header(B);
			if (isLoaded) await app.header(X);
			renameSync(f, `${f}-away`);
			linkTo(b);
			await (isLoaded ? app.refresh() : app.hydrate(X));
			await app.header(B);
			expect(real.registry.get(B).rootPath).toBe(link);
			app.failures.length = 0;
			return app;
		};

		it.each([
			["to its own repository again", true, () => x],
			["to its own one again, and that was not loaded", false, () => x],
			["to a third one", true, () => z],
		])(
			"is not made when the link then leads %s",
			async (_, isLoaded, target) => {
				const app = await lendTheLink(isLoaded);
				linkTo(target());
				const before = [b, x, z].map(stateOf);

				await expect(
					real.service.previewCreateWorktree(real.registry.get(B), "new"),
				).rejects.toThrow(refusalAt(link));
				await app.createWorktree("new");

				expect(app.failures).toContain(refusalAt(link));
				expect([b, x, z].map(stateOf)).toEqual(before);
			},
		);

		it("is made in its repository as long as the link leads there", async () => {
			const app = await lendTheLink(true);
			const before = [x, z].map(stateOf);

			await app.createWorktree("new");

			expect(stateOf(b).branches).toContain("new");
			expect([x, z].map(stateOf)).toEqual(before);
		});
	});

	describe("for a workspace that was opened at a link", () => {
		beforeEach(() => linkTo(b));

		it("is not made in another repository that the link leads to since the last refresh", async () => {
			const app = await startAt(link);
			linkTo(x);
			const before = [b, x].map(stateOf);

			await app.createWorktree("new");

			expect(app.failures).toEqual([refusalAt(link)]);
			expect([b, x].map(stateOf)).toEqual(before);

			// The refresh after a refusal takes the workspace to its main folder.
			await app.createWorktree("new");

			expect(app.failures).toEqual([refusalAt(link)]);
			expect(app.session(B, join(b, ".worktrees", "new"))).toBeDefined();
			expect(stateOf(x)).toEqual(before[1]);
		});

		it("the dialog for one does not fetch into another repository", async () => {
			await startAt(link);
			linkTo(x);
			git(x, "remote", "add", "origin", z);
			git(x, "update-ref", "refs/remotes/origin/pruned", "HEAD");
			const refs = git(x, "for-each-ref");

			expect(await real.service.refreshRemote(real.registry.get(B))).toEqual({
				ok: false,
				error: refusalAt(link),
			});

			expect(git(x, "for-each-ref")).toBe(refs);
		});

		it("is not made if the link leads elsewhere after the preview", async () => {
			await startAt(link);
			const preview = real.service.previewCreateWorktree.bind(real.service);
			vi.spyOn(real.service, "previewCreateWorktree").mockImplementation(
				async (...asked) => {
					const previewed = await preview(...asked);
					linkTo(x);
					return previewed;
				},
			);
			const before = [b, x].map(stateOf);

			await expect(
				real.service.createWorktree(real.registry.get(B), "new"),
			).rejects.toThrow(refusalAt(link));

			expect([b, x].map(stateOf)).toEqual(before);
		});

		it("is made when the link leads to the renamed folder of the same repository", async () => {
			const app = await startAt(link);
			const renamed = join(real.dir, "b2");
			renameSync(b, renamed);
			linkTo(renamed);

			await app.createWorktree("new");

			expect(app.failures).toEqual([]);
			expect(app.session(B, join(renamed, ".worktrees", "new"))).toBeDefined();
		});

		it.each([
			["the same repository", () => b, true],
			["another one", () => x, false],
		])(
			"goes by the folder if the repository has no id: %s",
			async (_, target, isMade) => {
				await startAt(link);
				linkTo(target());

				const made = real.service.createWorktree(
					{ ...real.registry.get(B), repoId: null },
					"new",
				);

				if (isMade) await made;
				else await expect(made).rejects.toThrow(refusalAt(link));
				expect(stateOf(target()).branches.includes("new")).toBe(isMade);
			},
		);
	});

	it.each([
		["without an id", []],
		["with an id of its own", ["config", "phingoo.repoId", "another"]],
	])(
		"is made in a repository that was cloned again at the same path, %s",
		async (_, setId) => {
			const app = await startAt(b);
			rmSync(b, { recursive: true });
			makeRepository(b);
			if (setId.length > 0) git(b, ...setId);
			const { config } = stateOf(b);

			await app.createWorktree("new");

			expect(app.failures).toEqual([]);
			expect(app.session(B, join(b, ".worktrees", "new"))).toBeDefined();
			expect(stateOf(b).config).toBe(config);
		},
	);
});
