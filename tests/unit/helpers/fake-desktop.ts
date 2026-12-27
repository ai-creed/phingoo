import type { Worktree } from "../../../shared/models/worktree";
import { repo, worktree } from "./saved-workspace";

type Call =
	| "open"
	| "list worktrees"
	| "list worktree ids"
	| "create worktree"
	| "remove worktree"
	| "list terminals"
	| "create terminal"
	| "stop terminal"
	| "rebind"
	| "open file"
	| "save file";
type Terminal = { id: string; workspaceId: string; worktreeId: string };
type OpenFile = {
	workspaceId: string;
	worktreeId: string;
	relativePath: string;
};

const untouched = () => ({
	/** The workspace that each folder opens. */
	folders: {} as Record<string, string>,
	/** The folder that each was opened at last; git runs there. */
	roots: {} as Record<string, string>,
	/** What git lists for each workspace. */
	worktrees: {} as Record<string, Worktree[]>,
	/** The text and the time of each file, by its path. */
	files: {} as Record<string, { content: string; mtimeMs: number }>,
	/** The files with unsaved edits, by path: the window asks before it closes. */
	unsaved: new Set<string>(),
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
	/** How many calls to the real services are on their way. */
	working: 0,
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

/** Only a worktree that git lists by now can be read from and written to. */
function pathOf({ workspaceId, worktreeId, relativePath }: OpenFile): string {
	if (!backend.worktrees[workspaceId].some(({ id }) => id === worktreeId)) {
		throw new Error(`no worktree ${worktreeId}`);
	}
	return `${worktreeId}/${relativePath}`;
}

const silent = () => () => {};

type Exit = (event: { sessionId: string; exitCode: number }) => void;
const exitListeners = new Set<Exit>();

/** The shell of a terminal ends. The window is told as it leaves the list. */
export function exitTerminal(sessionId: string): void {
	if (!backend.running.delete(sessionId)) return;
	for (const tell of exitListeners) tell({ sessionId, exitCode: 0 });
}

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
			const isThere = !root || !!backend.folders[root];
			await answered("list worktrees");
			if (!isThere) throw new Error(`no ${root}`);
			return listed;
		},
		listWorktreeIds: async (workspaceId: string) => {
			await answered("list worktree ids");
			return backend.worktrees[workspaceId].map(({ id }) => id);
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
		previewRemoveWorktree: async (
			_workspaceId: string,
			worktreeId: string,
		) => ({
			...worktree(worktreeId, false),
			worktreeId,
			isDirty: false,
		}),
		removeWorktree: async (workspaceId: string, worktreeId: string) => {
			await answered("remove worktree");
			delete backend.folders[worktreeId];
			backend.worktrees[workspaceId] = backend.worktrees[workspaceId].filter(
				({ id }) => id !== worktreeId,
			);
		},
	},
	files: {
		openForEdit: async (
			workspaceId: string,
			worktreeId: string,
			relativePath: string,
		) => {
			const file =
				backend.files[pathOf({ workspaceId, worktreeId, relativePath })];
			await answered("open file");
			return file ? { ok: true, ...file } : { ok: false, reason: "not-found" };
		},
		save: async ({
			content,
			expectedMtimeMs,
			...file
		}: OpenFile & { content: string; expectedMtimeMs: number }) => {
			const path = pathOf(file);
			const { mtimeMs } = backend.files[path];
			if (mtimeMs !== expectedMtimeMs) {
				return {
					ok: false,
					reason: "mtime-conflict",
					currentMtimeMs: mtimeMs,
				};
			}
			backend.files[path] = { content, mtimeMs: mtimeMs + 1 };
			await answered("save file");
			return { ok: true, mtimeMs: mtimeMs + 1 };
		},
	},
	app: {
		setEditorDirty: async ({
			worktreeId,
			relativePath,
			dirty,
		}: OpenFile & { dirty: boolean }) => {
			const path = `${worktreeId}/${relativePath}`;
			if (dirty) backend.unsaved.add(path);
			else backend.unsaved.delete(path);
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
			// It is only told to end: the answer comes before the exit.
			backend.working++;
			setImmediate(() => {
				exitTerminal(id);
				backend.working--;
			});
		},
		sendInput: async (id: string, data: string) => {
			if (!backend.running.has(id)) throw new Error(`no terminal ${id}`);
			backend.sent.push(`${id}: ${data.trim()}`);
		},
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
