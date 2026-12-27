import type { AppWorkspace } from "../../../../shared/models/app-workspace";
import type { Repository } from "../../../../shared/models/repository";
import {
	knownRepository,
	leadsElsewhere,
	type KnownRepository,
} from "./workspace-persistence";

export type RegisteredRepository = {
	workspaceId: string;
	repository: Repository;
};

type Options = {
	openRepository: (path: string) => Promise<RegisteredRepository>;
	entryOf: (workspaceId: string) => AppWorkspace | undefined;
	setRoot: (workspaceId: string, repository: Repository) => void;
};
type Use<T> = (opened: RegisteredRepository) => Promise<T>;

/**
 * Keeps the window and the main process at the same root for every workspace.
 *
 * The main process works in the folder that was opened last, whoever asked for
 * it, and only its answer names the workspace. So each opening is followed by a
 * turn of that workspace, which ends with both sides at one root: the one that
 * the window has by then, or where else its repository is known to be, or what
 * was opened.
 */
export function createWorkspaceRoots({
	openRepository,
	entryOf,
	setRoot,
}: Options) {
	const roots = new Map<string, Repository>();
	const turns = new Map<string, Promise<void>>();

	const open = async (path: string) => {
		const opened = await openRepository(path);
		roots.set(opened.workspaceId, opened.repository);
		return opened;
	};

	/**
	 * Opens a repository at the first of its known folders that still leads to
	 * it. If none does, this resolves to whatever its root leads to by now, and
	 * throws if that is nothing.
	 */
	const findKnown = async (
		known: KnownRepository,
	): Promise<RegisteredRepository> => {
		const [rootPath] = known.folders;
		let other: RegisteredRepository | undefined;
		let failure: unknown;
		for (const path of known.folders) {
			try {
				const opened = await open(path);
				if (!leadsElsewhere(known, opened.repository)) {
					if (other) letGo(other);
					return opened;
				}
				if (path === rootPath) other = opened;
				else letGo(opened);
			} catch (error) {
				failure ??= error;
			}
		}
		if (!other) throw failure;
		return other;
	};

	const findOwn = async (workspaceId: string, known: KnownRepository) => {
		const opened = await findKnown(known).catch(() => null);
		if (opened?.workspaceId === workspaceId) return opened.repository;
		if (opened) letGo(opened);
		return undefined;
	};

	const settle = async (workspaceId: string, added?: Repository) => {
		const entry = entryOf(workspaceId);
		const opened = roots.get(workspaceId);
		if (!entry || !opened) return;
		const { rootPath } = entry.repository;
		if (opened.rootPath === rootPath) return;
		const known = knownRepository(entry);
		const own = await findOwn(workspaceId, known);
		// The link of another workspace can lead to this one. That does not tell
		// where a linked worktree is that is away.
		const elsewhere = known.isLinked ? undefined : opened;
		const repository = own ?? added ?? elsewhere;
		if (repository && repository.rootPath !== rootPath) {
			setRoot(workspaceId, repository);
		}
	};

	const inTurn = async <T>(
		workspaceId: string,
		work: () => Promise<T>,
		added?: Repository,
	): Promise<T> => {
		while (turns.has(workspaceId)) await turns.get(workspaceId);
		const working = work().finally(() => settle(workspaceId, added));
		const end = () => void turns.delete(workspaceId);
		turns.set(workspaceId, working.then(end, end));
		return working;
	};

	/**
	 * Has the main process go back to the root of a workspace, if that did not take
	 * over what was opened. Whoever has a turn must not wait for it.
	 */
	const letGo = ({ workspaceId }: { workspaceId: string }) =>
		void inTurn(workspaceId, async () => {});

	/**
	 * If others are at the workspace that answers, it is opened again after them:
	 * by then the path can lead to another one.
	 */
	const openFor = async <T>(
		opening: () => Promise<RegisteredRepository>,
		use: Use<T>,
		isAdded = false,
	): Promise<T> => {
		let opened = await opening();
		while (turns.has(opened.workspaceId)) {
			await turns.get(opened.workspaceId);
			opened = await opening();
		}
		return inTurn(
			opened.workspaceId,
			() => use(opened),
			isAdded ? opened.repository : undefined,
		);
	};

	return {
		/** Where the main process works for a workspace. */
		rootOf: (workspaceId: string) => roots.get(workspaceId),

		/** Resolves once nobody is at the workspace. */
		settled: async (workspaceId: string) => {
			while (turns.has(workspaceId)) await turns.get(workspaceId);
		},

		/**
		 * Opens a folder for `use`, which can have its workspace take it as its
		 * root. `makeWay` comes before, when nobody waits for that workspace yet.
		 */
		openAdded: <T>(path: string, makeWay: Use<void>, use: Use<T>) =>
			openFor(
				async () => {
					const opened = await open(path);
					await makeWay(opened).catch((error) => {
						letGo(opened);
						throw error;
					});
					return opened;
				},
				use,
				true,
			),

		/** Opens a loaded workspace where its repository is by now. */
		openAgain: <T>(entry: AppWorkspace, use: Use<T>) =>
			openFor(
				() => findKnown(knownRepository(entryOf(entry.workspaceId) ?? entry)),
				use,
			),

		letGo,

		/** To load what was saved. This waits for nobody, and nobody for it. */
		openSaved: async <T>(known: KnownRepository, use: Use<T>): Promise<T> => {
			const opened = await findKnown(known);
			try {
				return await use(opened);
			} finally {
				letGo(opened);
			}
		},

		/** Within `use`: opens the root that the workspace has, if that does. */
		reopenRoot: ({ workspaceId, repository }: AppWorkspace) =>
			findOwn(workspaceId, {
				repoId: repository.repoId,
				folders: [repository.rootPath],
				isLinked: false,
				ids: [],
			}),
	};
}
