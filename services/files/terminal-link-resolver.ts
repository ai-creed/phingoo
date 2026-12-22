import { lstat, realpath, stat } from "node:fs/promises";
import { dirname, relative, sep } from "node:path";
import type {
	TerminalLinkCandidate,
	TerminalLinkResolution,
} from "../../shared/contracts/commands.js";
import type { GitChange } from "../../shared/models/git-change.js";
import { resolveWithinWorktree } from "./worktree-path.js";

type Deps = {
	listAllUnignoredFiles(worktreePath: string): Promise<string[]>;
	listRootIgnoredFiles(worktreePath: string): Promise<string[]>;
	listChangedFiles(worktreePath: string): Promise<GitChange[]>;
};

function isInside(root: string, target: string): boolean {
	return target === root || target.startsWith(root + sep);
}

function basename(relativePath: string): string {
	return relativePath.slice(relativePath.lastIndexOf("/") + 1);
}

/**
 * Shares one load per key while it runs. A finished load is not kept: the next
 * request has to see a file created or deleted since.
 */
class InFlightLoads<T> {
	private readonly loads = new Map<string, Promise<T>>();

	get(key: string, load: () => Promise<T>): Promise<T> {
		const known = this.loads.get(key);
		if (known) return known;
		const started = load();
		this.loads.set(key, started);
		const drop = () => this.loads.delete(key);
		started.then(drop, drop);
		return started;
	}
}

/** Real path of `absolute`, or of its deepest ancestor that exists. */
async function realpathOfDeepestAncestor(
	absolute: string,
): Promise<string | null> {
	let current = absolute;
	for (;;) {
		try {
			return await realpath(current);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "ENOENT" && code !== "ENOTDIR") return null;
			// A dangling symlink also fails realpath; climbing past it would judge
			// the path by a parent that the symlink does not lead through.
			const entry = await lstat(current).catch(() => null);
			if (entry?.isSymbolicLink()) return null;
			const parent = dirname(current);
			if (parent === current) return null;
			current = parent;
		}
	}
}

/**
 * Decides which terminal link candidates name a real file of the worktree.
 * Everything here runs in main: the renderer only learns the relative paths
 * that survived the checks.
 */
type Listing = { names: Map<string, Set<string>>; deleted: Set<string> };

export class TerminalLinkResolver {
	private readonly deletedByWorktree = new InFlightLoads<Set<string>>();
	private readonly listingByWorktree = new InFlightLoads<Listing>();

	constructor(private readonly deps: Deps) {}

	private loadDeleted(worktreePath: string): Promise<Set<string>> {
		return this.deletedByWorktree.get(worktreePath, async () => {
			const changes = await this.deps.listChangedFiles(worktreePath);
			return new Set(
				changes
					.filter((change) => change.status === "D")
					.map((change) => change.path),
			);
		});
	}

	private loadListing(
		worktreePath: string,
		loadDeleted: () => Promise<Set<string>>,
	): Promise<Listing> {
		return this.listingByWorktree.get(worktreePath, async () => {
			const [unignored, rootIgnored, deleted] = await Promise.all([
				this.deps.listAllUnignoredFiles(worktreePath),
				this.deps.listRootIgnoredFiles(worktreePath),
				loadDeleted(),
			]);
			const names = new Map<string, Set<string>>();
			for (const rel of [...unignored, ...rootIgnored, ...deleted]) {
				const key = basename(rel).normalize("NFC");
				const members = names.get(key) ?? new Set<string>();
				members.add(rel);
				names.set(key, members);
			}
			return { names, deleted };
		});
	}

	async resolve(
		worktreePath: string,
		candidates: TerminalLinkCandidate[],
	): Promise<TerminalLinkResolution[]> {
		const root = await realpath(worktreePath).catch(() => null);
		if (root === null) return [];

		// Held for the whole request: every candidate is judged by one reading of
		// the worktree, and a failed listing is not retried per candidate.
		let deletedLoad: Promise<Set<string>> | null = null;
		const loadDeleted = () => (deletedLoad ??= this.loadDeleted(worktreePath));
		let namesLoad: Promise<Map<string, Set<string>>> | null = null;
		const loadNames = () =>
			(namesLoad ??= this.loadListing(worktreePath, loadDeleted).then(
				(listing) => {
					deletedLoad ??= Promise.resolve(listing.deleted);
					return listing.names;
				},
			));

		// One acceptance rule for every target, whatever its kind. An escape by
		// real path is final: the deleted set never overrides it.
		const accept = async (rel: string): Promise<string | null> => {
			const {
				absolute,
				root: lexicalRoot,
				inside,
			} = resolveWithinWorktree(worktreePath, rel);
			if (!inside || absolute === lexicalRoot) return null;

			const real = await realpathOfDeepestAncestor(absolute);
			if (real === null || !isInside(root, real)) return null;

			const normalized = relative(lexicalRoot, absolute).split(sep).join("/");
			const stats = await stat(absolute).catch(() => null);
			if (stats !== null) return stats.isFile() ? normalized : null;
			return (await loadDeleted()).has(normalized) ? normalized : null;
		};

		const results: TerminalLinkResolution[] = [];
		for (const candidate of candidates) {
			let relativePath: string | null = null;
			try {
				if (candidate.kind === "path") {
					relativePath = await accept(candidate.value);
				} else {
					const members = (await loadNames()).get(
						candidate.value.normalize("NFC"),
					);
					if (members?.size === 1) {
						relativePath = await accept([...members][0]);
					}
				}
			} catch {
				relativePath = null;
			}
			if (relativePath !== null) {
				results.push({
					kind: candidate.kind,
					value: candidate.value,
					relativePath,
				});
			}
		}
		return results;
	}
}
