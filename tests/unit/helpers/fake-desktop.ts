import type { Worktree } from "../../../shared/models/worktree";
import { repo, worktree } from "./saved-workspace";

type Call =
	| "open"
	| "list worktrees"
	| "create worktree"
	| "remove worktree"
	| "list terminals"
	| "create terminal"
	| "stop terminal"
	| "rebind";
type Terminal = { id: string; workspaceId: string; worktreeId: string };

const untouched = () => ({
	/** The workspace that each folder opens. */
	folders: {} as Record<string, string>,
	/** The folder that each was opened at last; git runs there. */
	roots: {} as Record<string, string>,
	/** What git lists for each workspace. */
	worktrees: {} as Record<string, Worktree[]>,
	running: new Map<string, Terminal>(),
	/** Where terminals were started, in that order: the first is t1. */
	created: [] as string[],
	/** The terminal that does not start: 1 is the first. */
	failingTerminal: 0,
	sent: [] as string[],
	/** What was asked of the review comments. */
	rebased: [] as Record<string, string>[],
	holds: [] as Call[],
	/** The calls that wait, in the order they were made. */
	held: [] as { call: Call; go: () => void }[],
	fails: [] as Call[],
});

/** What the main process has and does, for the real hooks to work with. */
export const backend = {
	...untouched(),
	reset: () => Object.assign(backend, untouched()),
};

async function answered(call: Call): Promise<void> {
	if (backend.holds.includes(call)) {
		await new Promise<void>((go) => backend.held.push({ call, go }));
	}
	if (backend.fails.includes(call)) throw new Error(`cannot ${call}`);
}

const silent = () => () => {};

type Exit = (event: { sessionId: string; exitCode: null }) => void;
const exitListeners = new Set<Exit>();

export const desktopClient = {
	workspace: {
		openRepository: async (path: string) => {
			await answered("open");
			const workspaceId = backend.folders[path];
			if (!workspaceId) throw new Error(`no repository at ${path}`);
			backend.roots[workspaceId] = path;
			return { workspaceId, repository: repo(path) };
		},
		writeRestoreState: async () => {},
	},
	repository: {
		listWorktrees: async (workspaceId: string) => {
			const listed = backend.worktrees[workspaceId];
			const root = backend.roots[workspaceId];
			await answered("list worktrees");
			if (root && !backend.folders[root]) throw new Error(`no ${root}`);
			return listed;
		},
		createWorktree: async (workspaceId: string, name: string) => {
			await answered("create worktree");
			const [main] = backend.worktrees[workspaceId];
			const created = worktree(`${main.path}/.worktrees/${name}`, false);
			backend.worktrees[workspaceId] = [
				...backend.worktrees[workspaceId],
				created,
			];
			return created;
		},
		removeWorktree: async (workspaceId: string, worktreeId: string) => {
			await answered("remove worktree");
			delete backend.folders[worktreeId];
			backend.worktrees[workspaceId] = backend.worktrees[workspaceId].filter(
				({ id }) => id !== worktreeId,
			);
		},
	},
	reviewComments: {
		rebaseWorktreeIds: async (movedIds: Record<string, string>) =>
			void backend.rebased.push(movedIds),
	},
	terminals: {
		list: async (workspaceId: string) => {
			const live = [...backend.running.values()]
				.filter((terminal) => terminal.workspaceId === workspaceId)
				.map((terminal) => ({
					...terminal,
					status: "running",
					exitCode: null,
				}));
			await answered("list terminals");
			return live;
		},
		create: async (workspaceId: string, worktreeId: string, cwd: string) => {
			const nth = backend.created.push(cwd);
			await answered("create terminal");
			if (nth === backend.failingTerminal) throw new Error("no terminal");
			const terminal = { id: `t${nth}`, workspaceId, worktreeId };
			backend.running.set(terminal.id, terminal);
			return { ...terminal, cwd, status: "running", exitCode: null };
		},
		stop: async (id: string) => {
			await answered("stop terminal");
			if (!backend.running.delete(id)) return;
			for (const tell of exitListeners) tell({ sessionId: id, exitCode: null });
		},
		sendInput: async (id: string, data: string) =>
			void backend.sent.push(`${id}: ${data.trim()}`),
		onOutput: silent,
		onState: silent,
		onExit: (listener: Exit) => {
			exitListeners.add(listener);
			return () => exitListeners.delete(listener);
		},
		onError: silent,
		onReplay: silent,
	},
	agentPtys: {
		remove: async () => {},
		rebindIntent: () => answered("rebind"),
		rebindCancel: async () => {},
	},
	diagnostics: {
		logShellEvent: async () => {},
		logAttentionEvent: () => {},
	},
};
