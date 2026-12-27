// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

const { handlers, handleMock, listeners, onMock } = vi.hoisted(() => {
	const handlers = new Map<
		string,
		(event: unknown, payload: unknown) => unknown
	>();
	const handleMock = vi.fn(
		(
			channel: string,
			handler: (event: unknown, payload: unknown) => unknown,
		) => {
			handlers.set(channel, handler);
		},
	);
	const listeners = new Map<
		string,
		(event: unknown, payload: unknown) => unknown
	>();
	const onMock = vi.fn(
		(
			channel: string,
			listener: (event: unknown, payload: unknown) => unknown,
		) => {
			listeners.set(channel, listener);
		},
	);
	return { handlers, handleMock, listeners, onMock };
});

const { worktreeServiceInstance, fileServiceInstance } = vi.hoisted(() => {
	const worktreeServiceInstance = {
		setRepositoryRoot: vi.fn(),
		listWorktrees: vi.fn(),
		listWorktreeIds: vi.fn(),
		findWorktree: vi.fn(),
		previewCreateWorktree: vi.fn(),
		createWorktree: vi.fn(),
		previewRemoveWorktree: vi.fn(),
		removeWorktree: vi.fn(),
		listRemoteBranches: vi.fn(),
		refreshRemote: vi.fn(),
	};
	const fileServiceInstance = {
		listFiles: vi.fn(),
		listScopedFiles: vi.fn(),
		listWorktreeFiles: vi.fn(),
		listAllUnignoredFiles: vi.fn(),
		listRootIgnoredFiles: vi.fn(),
		readFile: vi.fn(),
	};
	return { worktreeServiceInstance, fileServiceInstance };
});

const { resolveSpy } = vi.hoisted(() => ({ resolveSpy: vi.fn() }));

vi.mock("../../../services/files/terminal-link-resolver.js", async () => {
	const actual = await vi.importActual<
		typeof import("../../../services/files/terminal-link-resolver.js")
	>("../../../services/files/terminal-link-resolver.js");
	class SpiedResolver extends actual.TerminalLinkResolver {
		override resolve(
			worktreePath: string,
			candidates: import("../../../shared/contracts/commands.js").TerminalLinkCandidate[],
		) {
			resolveSpy(worktreePath, candidates);
			return super.resolve(worktreePath, candidates);
		}
	}
	return { TerminalLinkResolver: SpiedResolver };
});

const { getAllWindowsMock } = vi.hoisted(() => ({
	getAllWindowsMock: vi.fn(() => [] as unknown[]),
}));

vi.mock("electron", () => ({
	app: {
		getPath: vi.fn(() => "/tmp/test-home"),
		getAppPath: vi.fn(() => "/tmp/app-resources"),
	},
	dialog: { showOpenDialog: vi.fn() },
	ipcMain: { handle: handleMock, on: onMock },
	BrowserWindow: { getAllWindows: getAllWindowsMock },
}));

vi.mock("../../../services/worktrees/worktree-service.js", () => {
	function WorktreeService(this: unknown) {
		return worktreeServiceInstance;
	}
	return { WorktreeService };
});

vi.mock("../../../services/files/file-service.js", () => {
	function FileService(this: unknown) {
		return fileServiceInstance;
	}
	return { FileService };
});

import { registerIpcHandlers } from "../../../electron/main/ipc.js";
import {
	createXbpBridgeController,
	type XbpBridgeController,
} from "../../../electron/main/xbp-boot.js";
import type { XbpHostService } from "../../../services/xbp/xbp-host-service.js";
import {
	SettingsService,
	type PersistenceFsAdapter,
} from "../../../services/settings/settings-service.js";
import type { PersistedSettingsV1 } from "../../../shared/models/persisted-settings.js";

describe("registerIpcHandlers diagnostics", () => {
	beforeEach(() => {
		handlers.clear();
		handleMock.mockClear();
		listeners.clear();
		onMock.mockClear();
	});

	const registerWith = (overrides: {
		shellEventLog?: unknown;
		agentAttentionLogger?: unknown;
	}) => {
		registerIpcHandlers(
			{
				isDestroyed: () => false,
				webContents: { isDestroyed: () => false, send: vi.fn() },
			} as never,
			{
				workspacePersistence: {
					readState: vi.fn(),
					writeState: vi.fn(),
				} as never,
				settingsService: {
					readState: vi.fn(),
					readStateSync: vi.fn(),
					writeState: vi.fn(),
				} as never,
				workspaceRegistry: { register: vi.fn(), get: vi.fn() } as never,
				worktreeService: worktreeServiceInstance as never,
				shellEventLog: overrides.shellEventLog as never,
				agentAttentionLogger: overrides.agentAttentionLogger as never,
				review: {
					service: {
						onChange: vi.fn(() => () => {}),
						removeByWorktree: vi.fn(),
						listByWorktree: vi.fn(() => []),
						create: vi.fn(),
						markAddressed: vi.fn(),
						reopen: vi.fn(),
						delete: vi.fn(),
						rebaseWorktreeIds: vi.fn(),
					},
					mcpStatus: { port: null, bindError: null, getUrl: () => null },
					worktreePathResolver: { resolve: vi.fn(), refresh: vi.fn() },
				} as never,
				getCortexEnabled: () => false,
				resolveCortexBinary: async () => null,
			},
		);
	};

	const validAttentionEvent = {
		type: "classifier" as const,
		ts: 1700000000000,
		worktreeId: "w1",
		processId: "p1",
		provider: "claude" as const,
		state: "failed" as const,
		matchedPattern: "\\b(error|failed|exception)\\b",
		inputSample: "Error: boom",
		inputPrev: "",
	};

	it("registers diagnostics:attention-event as a one-way listener and forwards valid payloads", () => {
		const appendMock = vi.fn().mockResolvedValue(undefined);
		registerWith({ agentAttentionLogger: { append: appendMock } });

		const listener = listeners.get("diagnostics:attention-event");
		expect(listener).toBeTypeOf("function");
		listener?.({}, validAttentionEvent);

		expect(appendMock).toHaveBeenCalledWith(
			expect.objectContaining({ type: "classifier", state: "failed" }),
		);
	});

	it("drops malformed attention payloads without calling the logger", () => {
		const appendMock = vi.fn().mockResolvedValue(undefined);
		registerWith({ agentAttentionLogger: { append: appendMock } });

		const listener = listeners.get("diagnostics:attention-event");
		listener?.({}, { type: "classifier", state: "not-a-state" });

		expect(appendMock).not.toHaveBeenCalled();
	});

	it("does not throw when the attention logger is absent", () => {
		registerWith({ agentAttentionLogger: undefined });

		const listener = listeners.get("diagnostics:attention-event");
		expect(() => listener?.({}, validAttentionEvent)).not.toThrow();
	});

	it("registers diagnostics:logShellEvent and forwards payload to the log service", async () => {
		const logMock = vi.fn();
		registerIpcHandlers(
			{
				isDestroyed: () => false,
				webContents: { isDestroyed: () => false, send: vi.fn() },
			} as never,
			{
				workspacePersistence: {
					readState: vi.fn(),
					writeState: vi.fn(),
				} as never,
				settingsService: {
					readState: vi.fn(),
					readStateSync: vi.fn(),
					writeState: vi.fn(),
				} as never,
				workspaceRegistry: { register: vi.fn(), get: vi.fn() } as never,
				worktreeService: worktreeServiceInstance as never,
				shellEventLog: { log: logMock } as never,
				review: {
					service: {
						onChange: vi.fn(() => () => {}),
						removeByWorktree: vi.fn(),
						listByWorktree: vi.fn(() => []),
						create: vi.fn(),
						markAddressed: vi.fn(),
						reopen: vi.fn(),
						delete: vi.fn(),
						rebaseWorktreeIds: vi.fn(),
					},
					mcpStatus: { port: null, bindError: null, getUrl: () => null },
					worktreePathResolver: { resolve: vi.fn(), refresh: vi.fn() },
				} as never,
				getCortexEnabled: () => false,
				resolveCortexBinary: async () => null,
			},
		);

		const handler = handlers.get("diagnostics:logShellEvent");
		expect(handler).toBeTypeOf("function");
		await handler?.(
			{},
			{
				source: "renderer",
				event: "renderer-start",
				windowId: 1,
				rendererAt: "2026-04-12T00:00:00.000Z",
				rendererSeq: 1,
				data: {},
			},
		);

		expect(logMock).toHaveBeenCalledWith(
			expect.objectContaining({ event: "renderer-start", rendererSeq: 1 }),
		);
	});

	it("drops malformed diagnostics payloads without throwing", async () => {
		const logMock = vi.fn();
		registerIpcHandlers(
			{
				isDestroyed: () => false,
				webContents: { isDestroyed: () => false, send: vi.fn() },
			} as never,
			{
				workspacePersistence: {
					readState: vi.fn(),
					writeState: vi.fn(),
				} as never,
				settingsService: {
					readState: vi.fn(),
					readStateSync: vi.fn(),
					writeState: vi.fn(),
				} as never,
				workspaceRegistry: { register: vi.fn(), get: vi.fn() } as never,
				worktreeService: worktreeServiceInstance as never,
				shellEventLog: { log: logMock } as never,
				review: {
					service: {
						onChange: vi.fn(() => () => {}),
						removeByWorktree: vi.fn(),
						listByWorktree: vi.fn(() => []),
						create: vi.fn(),
						markAddressed: vi.fn(),
						reopen: vi.fn(),
						delete: vi.fn(),
						rebaseWorktreeIds: vi.fn(),
					},
					mcpStatus: { port: null, bindError: null, getUrl: () => null },
					worktreePathResolver: { resolve: vi.fn(), refresh: vi.fn() },
				} as never,
				getCortexEnabled: () => false,
				resolveCortexBinary: async () => null,
			},
		);

		const handler = handlers.get("diagnostics:logShellEvent");
		const result = await Promise.resolve(handler?.({}, { bad: true }));
		expect(result).toBeUndefined();
		expect(logMock).not.toHaveBeenCalled();
	});
});

describe("registerIpcHandlers files:listWorktree identity resolution", () => {
	beforeEach(() => {
		handlers.clear();
		handleMock.mockClear();
		worktreeServiceInstance.findWorktree.mockReset();
		fileServiceInstance.listWorktreeFiles.mockReset();
	});

	const register = (registryGet: (workspaceId: string) => unknown) => {
		registerIpcHandlers(
			{
				id: 1,
				isDestroyed: () => false,
				webContents: { isDestroyed: () => false, send: vi.fn() },
			} as never,
			{
				workspacePersistence: {
					readState: vi.fn(),
					writeState: vi.fn(),
				} as never,
				settingsService: {
					readState: vi.fn(),
					readStateSync: vi.fn(),
					writeState: vi.fn(),
				} as never,
				workspaceRegistry: {
					register: vi.fn(),
					get: vi.fn(registryGet),
				} as never,
				worktreeService: worktreeServiceInstance as never,
				review: {
					service: {
						onChange: vi.fn(() => () => {}),
						removeByWorktree: vi.fn(),
						listByWorktree: vi.fn(() => []),
						create: vi.fn(),
						markAddressed: vi.fn(),
						reopen: vi.fn(),
						delete: vi.fn(),
						rebaseWorktreeIds: vi.fn(),
					},
					mcpStatus: { port: null, bindError: null, getUrl: () => null },
					worktreePathResolver: { resolve: vi.fn(), refresh: vi.fn() },
				} as never,
				getCortexEnabled: () => false,
				resolveCortexBinary: async () => null,
			},
		);
		const handler = handlers.get("files:listWorktree");
		expect(handler).toBeTypeOf("function");
		return handler!;
	};

	it("rejects when the workspaceId is unknown", async () => {
		const handler = register(() => {
			throw new Error("Unknown workspace: wk-nope");
		});
		await expect(
			handler(
				{},
				{
					workspaceId: "wk-nope",
					worktreeId: "wt-x",
					includeIgnored: false,
				},
			),
		).rejects.toThrow(/Unknown workspace/);
		expect(worktreeServiceInstance.findWorktree).not.toHaveBeenCalled();
		expect(fileServiceInstance.listWorktreeFiles).not.toHaveBeenCalled();
	});

	it("rejects when the worktreeId is unknown under a known workspace", async () => {
		const repository = { repoId: "repo-1", rootPath: "/tmp/repo" };
		worktreeServiceInstance.findWorktree.mockRejectedValueOnce(
			new Error("Unknown worktree: wt-nope"),
		);
		const handler = register(() => repository);
		await expect(
			handler(
				{},
				{
					workspaceId: "wk-ok",
					worktreeId: "wt-nope",
					includeIgnored: false,
				},
			),
		).rejects.toThrow(/Unknown worktree/);
		expect(worktreeServiceInstance.findWorktree).toHaveBeenCalledWith(
			repository,
			"wt-nope",
		);
		expect(fileServiceInstance.listWorktreeFiles).not.toHaveBeenCalled();
	});

	it("resolves identity and returns the tracked file list on the happy path", async () => {
		const repository = { repoId: "repo-1", rootPath: "/tmp/repo" };
		const worktree = {
			id: "wt-ok",
			repositoryId: "repo-1",
			branchName: "main",
			path: "/tmp/repo/.worktrees/main",
			label: "main",
			isMain: true,
		};
		worktreeServiceInstance.findWorktree.mockResolvedValueOnce(worktree);
		fileServiceInstance.listWorktreeFiles.mockResolvedValueOnce([
			{ path: "README.md", ignored: false },
			{ path: "src/index.ts", ignored: false },
		]);
		const handler = register(() => repository);
		const result = await handler(
			{},
			{ workspaceId: "wk-ok", worktreeId: "wt-ok", includeIgnored: false },
		);
		expect(result).toEqual([
			{ path: "README.md", ignored: false },
			{ path: "src/index.ts", ignored: false },
		]);
		expect(worktreeServiceInstance.findWorktree).toHaveBeenCalledWith(
			repository,
			"wt-ok",
		);
		expect(fileServiceInstance.listWorktreeFiles).toHaveBeenCalledWith(
			"/tmp/repo/.worktrees/main",
			{ includeIgnored: false },
		);
	});

	it("rejects malformed payloads via schema validation", async () => {
		const handler = register(() => ({ repoId: "x", rootPath: "/tmp/x" }));
		await expect(
			handler({}, { worktreeId: "wt-x", includeIgnored: false }),
		).rejects.toThrow();
		await expect(
			handler(
				{},
				{ workspaceId: "", worktreeId: "wt-x", includeIgnored: false },
			),
		).rejects.toThrow();
		await expect(
			handler({}, { workspaceId: "wk-ok", worktreeId: "wt-x" }),
		).rejects.toThrow();
		expect(worktreeServiceInstance.findWorktree).not.toHaveBeenCalled();
	});
});

describe("registerIpcHandlers files:resolveTerminalLinks", () => {
	let root = "";
	let repo = "";
	const repository = { repoId: "repo-1", rootPath: "/tmp/repo" };

	beforeAll(async () => {
		root = realpathSync(mkdtempSync(join(tmpdir(), "ipl-")));
		const outside = join(root, "out");
		repo = join(root, "r");
		mkdirSync(outside);
		mkdirSync(repo);
		writeFileSync(join(outside, "secret.txt"), "secret\n");
		writeFileSync(join(outside, "x.txt"), "x\n");
		writeFileSync(join(repo, "inside.ts"), "export {};\n");
		symlinkSync(join(outside, "secret.txt"), join(repo, "leak.txt"));
		symlinkSync(outside, join(repo, "linkdir"));
		const git = (...args: string[]) =>
			execFileSync("git", args, { cwd: repo, stdio: "ignore" });
		git("init", "-b", "main");
		git("config", "user.email", "t@example.test");
		git("config", "user.name", "t");
		git("add", "-A");
		git("commit", "-m", "c");
		mkdirSync(join(repo, "d"));
		writeFileSync(join(repo, "d", "gone.txt"), "g\n");
		git("add", "-A");
		git("commit", "-m", "d");
		rmSync(join(repo, "d"), { recursive: true });
		symlinkSync(join(outside, "missing"), join(repo, "d"));
		const actual = await vi.importActual<
			typeof import("../../../services/files/file-service.js")
		>("../../../services/files/file-service.js");
		const real = new actual.FileService();
		fileServiceInstance.listAllUnignoredFiles.mockImplementation((path) =>
			real.listAllUnignoredFiles(path),
		);
		fileServiceInstance.listRootIgnoredFiles.mockImplementation((path) =>
			real.listRootIgnoredFiles(path),
		);
	});

	afterAll(() => {
		rmSync(root, { recursive: true, force: true });
	});

	beforeEach(() => {
		handlers.clear();
		handleMock.mockClear();
		resolveSpy.mockClear();
		worktreeServiceInstance.findWorktree.mockReset();
	});

	const register = (registryGet: (workspaceId: string) => unknown) => {
		registerIpcHandlers(
			{
				id: 1,
				isDestroyed: () => false,
				webContents: { isDestroyed: () => false, send: vi.fn() },
			} as never,
			{
				workspacePersistence: {
					readState: vi.fn(),
					writeState: vi.fn(),
				} as never,
				settingsService: {
					readState: vi.fn(),
					readStateSync: vi.fn(),
					writeState: vi.fn(),
				} as never,
				workspaceRegistry: {
					register: vi.fn(),
					get: vi.fn(registryGet),
				} as never,
				worktreeService: worktreeServiceInstance as never,
				review: {
					service: {
						onChange: vi.fn(() => () => {}),
						removeByWorktree: vi.fn(),
						listByWorktree: vi.fn(() => []),
						create: vi.fn(),
						markAddressed: vi.fn(),
						reopen: vi.fn(),
						delete: vi.fn(),
						rebaseWorktreeIds: vi.fn(),
					},
					mcpStatus: { port: null, bindError: null, getUrl: () => null },
					worktreePathResolver: { resolve: vi.fn(), refresh: vi.fn() },
				} as never,
				getCortexEnabled: () => false,
				resolveCortexBinary: async () => null,
			},
		);
		const handler = handlers.get("files:resolveTerminalLinks");
		expect(handler).toBeTypeOf("function");
		return handler!;
	};

	const worktreeAt = (path: string) => ({
		id: "wt-ok",
		repositoryId: "repo-1",
		branchName: "main",
		path,
		label: "main",
		isMain: true,
	});

	const payload = (candidates: unknown[]) => ({
		workspaceId: "wk-ok",
		worktreeId: "wt-ok",
		candidates,
	});

	it("rejects when the workspaceId is unknown", async () => {
		const handler = register(() => {
			throw new Error("Unknown workspace: wk-nope");
		});
		await expect(
			handler({}, { ...payload([]), workspaceId: "wk-nope" }),
		).rejects.toThrow(/Unknown workspace/);
		expect(worktreeServiceInstance.findWorktree).not.toHaveBeenCalled();
		expect(resolveSpy).not.toHaveBeenCalled();
	});

	it("rejects when the worktreeId is unknown", async () => {
		worktreeServiceInstance.findWorktree.mockRejectedValueOnce(
			new Error("Unknown worktree: wt-nope"),
		);
		const handler = register(() => repository);
		await expect(
			handler({}, { ...payload([]), worktreeId: "wt-nope" }),
		).rejects.toThrow(/Unknown worktree/);
		expect(worktreeServiceInstance.findWorktree).toHaveBeenCalledWith(
			repository,
			"wt-nope",
		);
		expect(resolveSpy).not.toHaveBeenCalled();
	});

	it.each([
		["an absolute path", { kind: "path", value: "/etc/hosts" }],
		["a .. segment", { kind: "path", value: "a/../../b" }],
		["a name with a separator", { kind: "name", value: "a/b" }],
	])(
		"rejects a payload with %s without calling the resolver",
		async (_l, bad) => {
			const handler = register(() => repository);
			await expect(
				handler({}, payload([{ kind: "path", value: "inside.ts" }, bad])),
			).rejects.toThrow();
			expect(worktreeServiceInstance.findWorktree).not.toHaveBeenCalled();
			expect(resolveSpy).not.toHaveBeenCalled();
		},
	);

	it("passes the registry-resolved worktree path, not anything from the payload", async () => {
		worktreeServiceInstance.findWorktree.mockResolvedValueOnce(
			worktreeAt(repo),
		);
		const handler = register(() => repository);
		const candidates = [{ kind: "path", value: "inside.ts" }];
		const result = await handler(
			{},
			{ ...payload(candidates), worktreePath: "/etc", path: "/etc" },
		);
		expect(resolveSpy).toHaveBeenCalledTimes(1);
		expect(resolveSpy).toHaveBeenCalledWith(repo, candidates);
		expect(result).toEqual([
			{ kind: "path", value: "inside.ts", relativePath: "inside.ts" },
		]);
	});

	it("returns [] for a symlink leaving the worktree, by path and by name", async () => {
		worktreeServiceInstance.findWorktree.mockResolvedValue(worktreeAt(repo));
		const handler = register(() => repository);
		await expect(
			handler({}, payload([{ kind: "path", value: "leak.txt" }])),
		).resolves.toEqual([]);
		await expect(
			handler({}, payload([{ kind: "name", value: "leak.txt" }])),
		).resolves.toEqual([]);
	});

	it("returns [] for a deleted path below a dangling directory symlink", async () => {
		worktreeServiceInstance.findWorktree.mockResolvedValue(worktreeAt(repo));
		const handler = register(() => repository);
		await expect(
			handler({}, payload([{ kind: "path", value: "d/gone.txt" }])),
		).resolves.toEqual([]);
		await expect(
			handler({}, payload([{ kind: "name", value: "gone.txt" }])),
		).resolves.toEqual([]);
	});

	it("returns [] for a file below a directory symlink leaving the worktree", async () => {
		worktreeServiceInstance.findWorktree.mockResolvedValue(worktreeAt(repo));
		const handler = register(() => repository);
		await expect(
			handler({}, payload([{ kind: "path", value: "linkdir/x.txt" }])),
		).resolves.toEqual([]);
		await expect(
			handler({}, payload([{ kind: "name", value: "x.txt" }])),
		).resolves.toEqual([]);
	});
});

describe("registerIpcHandlers repository remote branches", () => {
	beforeEach(() => {
		handlers.clear();
		handleMock.mockClear();
		worktreeServiceInstance.listRemoteBranches.mockReset();
		worktreeServiceInstance.refreshRemote.mockReset();
	});

	it.each([
		[
			"listRemoteBranches" as const,
			{ branches: ["origin/main"], defaultBranch: "origin/main" },
		],
		["listWorktreeIds" as const, ["/repo", "/repo/.worktrees/f"]],
	])(
		"%s parses the payload and delegates to the service",
		async (name, answer) => {
			const repo = { id: "r1" };
			const registry = { register: vi.fn(), get: vi.fn(() => repo) };
			worktreeServiceInstance[name].mockResolvedValue(answer);
			registerIpcHandlers(
				{
					isDestroyed: () => false,
					webContents: { isDestroyed: () => false, send: vi.fn() },
				} as never,
				{
					workspacePersistence: {
						readState: vi.fn(),
						writeState: vi.fn(),
					} as never,
					settingsService: {
						readState: vi.fn(),
						readStateSync: vi.fn(),
						writeState: vi.fn(),
					} as never,
					workspaceRegistry: registry as never,
					worktreeService: worktreeServiceInstance as never,
					shellEventLog: undefined as never,
					agentAttentionLogger: undefined as never,
					review: {
						service: { onChange: vi.fn(() => () => {}) },
						mcpStatus: { port: null, bindError: null, getUrl: () => null },
						worktreePathResolver: { resolve: vi.fn(), refresh: vi.fn() },
					} as never,
					getCortexEnabled: () => false,
					resolveCortexBinary: async () => null,
				},
			);

			const handler = handlers.get(`repository:${name}`)!;
			const result = await handler({}, { workspaceId: "ws1" });

			expect(registry.get).toHaveBeenCalledWith("ws1");
			expect(worktreeServiceInstance[name]).toHaveBeenCalledWith(repo);
			expect(result).toEqual(answer);
		},
	);

	it("createWorktree forwards an optional baseBranch to the service", async () => {
		const repo = { id: "r1" };
		const registry = { register: vi.fn(), get: vi.fn(() => repo) };
		worktreeServiceInstance.createWorktree.mockResolvedValue({ id: "wt1" });
		registerIpcHandlers(
			{
				isDestroyed: () => false,
				webContents: { isDestroyed: () => false, send: vi.fn() },
			} as never,
			{
				workspacePersistence: {
					readState: vi.fn(),
					writeState: vi.fn(),
				} as never,
				settingsService: {
					readState: vi.fn(),
					readStateSync: vi.fn(),
					writeState: vi.fn(),
				} as never,
				workspaceRegistry: registry as never,
				worktreeService: worktreeServiceInstance as never,
				shellEventLog: undefined as never,
				agentAttentionLogger: undefined as never,
				review: {
					service: { onChange: vi.fn(() => () => {}) },
					mcpStatus: { port: null, bindError: null, getUrl: () => null },
					worktreePathResolver: { resolve: vi.fn(), refresh: vi.fn() },
				} as never,
				getCortexEnabled: () => false,
				resolveCortexBinary: async () => null,
			},
		);

		const handler = handlers.get("repository:createWorktree")!;
		await handler(
			{},
			{ workspaceId: "ws1", name: "x", baseBranch: "origin/devel" },
		);

		expect(worktreeServiceInstance.createWorktree).toHaveBeenCalledWith(
			repo,
			"x",
			"origin/devel",
		);
	});

	it("refreshRemote delegates and returns the service result verbatim", async () => {
		const repo = { id: "r1" };
		const registry = { register: vi.fn(), get: vi.fn(() => repo) };
		worktreeServiceInstance.refreshRemote.mockResolvedValue({
			ok: false,
			error: "boom",
		});
		registerIpcHandlers(
			{
				isDestroyed: () => false,
				webContents: { isDestroyed: () => false, send: vi.fn() },
			} as never,
			{
				workspacePersistence: {
					readState: vi.fn(),
					writeState: vi.fn(),
				} as never,
				settingsService: {
					readState: vi.fn(),
					readStateSync: vi.fn(),
					writeState: vi.fn(),
				} as never,
				workspaceRegistry: registry as never,
				worktreeService: worktreeServiceInstance as never,
				shellEventLog: undefined as never,
				agentAttentionLogger: undefined as never,
				review: {
					service: { onChange: vi.fn(() => () => {}) },
					mcpStatus: { port: null, bindError: null, getUrl: () => null },
					worktreePathResolver: { resolve: vi.fn(), refresh: vi.fn() },
				} as never,
				getCortexEnabled: () => false,
				resolveCortexBinary: async () => null,
			},
		);

		const handler = handlers.get("repository:refreshRemote")!;
		const result = await handler({}, { workspaceId: "ws1" });

		expect(worktreeServiceInstance.refreshRemote).toHaveBeenCalledWith(repo);
		expect(result).toEqual({ ok: false, error: "boom" });
	});
});

// Direction 1 of the settings:write <-> usage bridge seam (spec §3.2): the
// Settings dialog's "usage telemetry" checkbox writes usageTelemetry through
// settings:write, not through the usage:setEnabled IPC handler, so without
// this the live main-process UsageHost worker keeps running/stopped until app
// restart even though the persisted `enabled` flag flipped.
describe("registerIpcHandlers settings:write usage-telemetry live sync", () => {
	const baseSettings = {
		version: 1 as const,
		theme: "system" as const,
		terminalFontSize: 13,
		restorePreference: "prompt" as const,
		restoreDepth: "stateEagerTerminalsLazy" as const,
		agentResume: "auto" as const,
		usageTelemetry: {
			enabled: false,
			includeUntracked: false,
			chipRange: "week" as const,
		},
	};

	beforeEach(() => {
		handlers.clear();
		handleMock.mockClear();
		getAllWindowsMock.mockReset();
		getAllWindowsMock.mockReturnValue([]);
	});

	const makeUsageHost = () => ({
		setEnabled: vi.fn(),
		applyChipRange: vi.fn(),
		applyIncludeUntracked: vi.fn(),
	});
	type UsageHostMock = ReturnType<typeof makeUsageHost>;

	const registerWith = (
		writeStateResult: unknown,
		usageHost?: UsageHostMock,
		usageSettingsBridge?: { refresh: ReturnType<typeof vi.fn> },
	) => {
		registerIpcHandlers(
			{
				isDestroyed: () => false,
				webContents: { isDestroyed: () => false, send: vi.fn() },
			} as never,
			{
				workspacePersistence: {
					readState: vi.fn(),
					writeState: vi.fn(),
				} as never,
				settingsService: {
					readState: vi.fn(),
					readStateSync: vi.fn(),
					writeState: vi.fn().mockResolvedValue(writeStateResult),
					lastSaved: vi.fn(() => writeStateResult),
				} as never,
				workspaceRegistry: { register: vi.fn(), get: vi.fn() } as never,
				worktreeService: worktreeServiceInstance as never,
				usageHost: usageHost as never,
				usageSettingsBridge: usageSettingsBridge as never,
				review: {
					service: {
						onChange: vi.fn(() => () => {}),
						removeByWorktree: vi.fn(),
						listByWorktree: vi.fn(() => []),
						create: vi.fn(),
						markAddressed: vi.fn(),
						reopen: vi.fn(),
						delete: vi.fn(),
						rebaseWorktreeIds: vi.fn(),
					},
					mcpStatus: { port: null, bindError: null, getUrl: () => null },
					worktreePathResolver: { resolve: vi.fn(), refresh: vi.fn() },
				} as never,
				getCortexEnabled: () => false,
				resolveCortexBinary: async () => null,
			},
		);
		return handlers.get("settings:write")!;
	};

	it("a usageTelemetry patch pushes the merged enabled flag into the live UsageHost", async () => {
		const usageHost = makeUsageHost();
		const handler = registerWith(baseSettings, usageHost);

		await handler(
			{},
			{
				patch: {
					usageTelemetry: {
						enabled: false,
						includeUntracked: false,
						chipRange: "week",
					},
				},
			},
		);

		expect(usageHost.setEnabled).toHaveBeenCalledTimes(1);
		expect(usageHost.setEnabled).toHaveBeenCalledWith(false);
	});

	it("live-applies the merged chipRange and includeUntracked (non-persisting) to the UsageHost", async () => {
		// Merged result differs from the patch to prove the handler forwards the
		// merged values (post deep-merge), not the raw sub-patch.
		const merged = {
			...baseSettings,
			usageTelemetry: {
				enabled: true,
				includeUntracked: true,
				chipRange: "month" as const,
			},
		};
		const usageHost = makeUsageHost();
		const handler = registerWith(merged, usageHost);

		await handler({}, { patch: { usageTelemetry: { enabled: true } } });

		expect(usageHost.applyChipRange).toHaveBeenCalledTimes(1);
		expect(usageHost.applyChipRange).toHaveBeenCalledWith("month");
		expect(usageHost.applyIncludeUntracked).toHaveBeenCalledTimes(1);
		expect(usageHost.applyIncludeUntracked).toHaveBeenCalledWith(true);
		expect(usageHost.setEnabled).toHaveBeenCalledWith(true);
	});

	it("refreshes the usage-settings-bridge snapshot from the merged settings", async () => {
		const merged = {
			...baseSettings,
			usageTelemetry: {
				enabled: true,
				includeUntracked: true,
				chipRange: "month" as const,
			},
		};
		const usageHost = makeUsageHost();
		const refresh = vi.fn();
		const handler = registerWith(merged, usageHost, { refresh });

		await handler({}, { patch: { usageTelemetry: { chipRange: "month" } } });

		expect(refresh).toHaveBeenCalledTimes(1);
		expect(refresh).toHaveBeenCalledWith(merged);
	});

	it("a patch that doesn't touch usageTelemetry never touches UsageHost or the bridge", async () => {
		const usageHost = makeUsageHost();
		const refresh = vi.fn();
		const handler = registerWith(baseSettings, usageHost, { refresh });

		await handler({}, { patch: { theme: "warm" } });

		expect(usageHost.setEnabled).not.toHaveBeenCalled();
		expect(usageHost.applyChipRange).not.toHaveBeenCalled();
		expect(usageHost.applyIncludeUntracked).not.toHaveBeenCalled();
		expect(refresh).not.toHaveBeenCalled();
	});

	it("does not throw when no UsageHost or bridge is wired", async () => {
		const handler = registerWith(baseSettings, undefined, undefined);

		await expect(
			handler({}, { patch: { usageTelemetry: { enabled: true } } }),
		).resolves.toEqual(baseSettings);
	});

	it("still broadcasts settings:changed to every window after syncing UsageHost", async () => {
		const send = vi.fn();
		getAllWindowsMock.mockReturnValue([
			{
				isDestroyed: () => false,
				webContents: { isDestroyed: () => false, send },
			},
		]);
		const usageHost = makeUsageHost();
		const handler = registerWith(baseSettings, usageHost);

		await handler({}, { patch: { usageTelemetry: { enabled: false } } });

		expect(send).toHaveBeenCalledWith("settings:changed", baseSettings);
	});
});

// Task 9: settings:write live-applies a phoneBridge patch's relayBaseUrl to
// the running XbpHostService via the same NON-persisting-applier funnel as
// usageTelemetry above. writeState() already persisted the merged result, so
// applyRelayBaseUrl() forwarding it cannot loop into another settings write.
describe("registerIpcHandlers settings:write phoneBridge relayBaseUrl live sync", () => {
	const baseSettings = {
		version: 1 as const,
		theme: "system" as const,
		terminalFontSize: 13,
		restorePreference: "prompt" as const,
		restoreDepth: "stateEagerTerminalsLazy" as const,
		agentResume: "auto" as const,
		usageTelemetry: {
			enabled: false,
			includeUntracked: false,
			chipRange: "week" as const,
		},
		phoneBridge: {
			enabled: true,
			pushWakeEnabled: true,
			relayBaseUrl: "wss://relay.example.com",
		},
	};

	beforeEach(() => {
		handlers.clear();
		handleMock.mockClear();
		getAllWindowsMock.mockReset();
		getAllWindowsMock.mockReturnValue([]);
	});

	const makePhoneBridgeApplier = () => ({
		applyRelayBaseUrl: vi.fn(),
	});
	type PhoneBridgeApplierMock = ReturnType<typeof makePhoneBridgeApplier>;

	const registerWith = (
		writeStateResult: unknown,
		getPhoneBridgeApplier?: () => PhoneBridgeApplierMock | null,
	) => {
		registerIpcHandlers(
			{
				isDestroyed: () => false,
				webContents: { isDestroyed: () => false, send: vi.fn() },
			} as never,
			{
				workspacePersistence: {
					readState: vi.fn(),
					writeState: vi.fn(),
				} as never,
				settingsService: {
					readState: vi.fn(),
					readStateSync: vi.fn(),
					writeState: vi.fn().mockResolvedValue(writeStateResult),
					lastSaved: vi.fn(() => writeStateResult),
				} as never,
				workspaceRegistry: { register: vi.fn(), get: vi.fn() } as never,
				worktreeService: worktreeServiceInstance as never,
				getPhoneBridgeApplier: getPhoneBridgeApplier as never,
				review: {
					service: {
						onChange: vi.fn(() => () => {}),
						removeByWorktree: vi.fn(),
						listByWorktree: vi.fn(() => []),
						create: vi.fn(),
						markAddressed: vi.fn(),
						reopen: vi.fn(),
						delete: vi.fn(),
						rebaseWorktreeIds: vi.fn(),
					},
					mcpStatus: { port: null, bindError: null, getUrl: () => null },
					worktreePathResolver: { resolve: vi.fn(), refresh: vi.fn() },
				} as never,
				getCortexEnabled: () => false,
				resolveCortexBinary: async () => null,
			},
		);
		return handlers.get("settings:write")!;
	};

	it("a phoneBridge patch pushes the merged relayBaseUrl into the live applier exactly once", async () => {
		const applier = makePhoneBridgeApplier();
		const handler = registerWith(baseSettings, () => applier);

		await handler(
			{},
			{
				patch: {
					phoneBridge: { relayBaseUrl: "wss://relay.example.com" },
				},
			},
		);

		expect(applier.applyRelayBaseUrl).toHaveBeenCalledTimes(1);
		expect(applier.applyRelayBaseUrl).toHaveBeenCalledWith(
			"wss://relay.example.com",
		);
	});

	it("a patch that doesn't touch phoneBridge never calls the applier", async () => {
		const applier = makePhoneBridgeApplier();
		const handler = registerWith(baseSettings, () => applier);

		await handler({}, { patch: { theme: "warm" } });

		expect(applier.applyRelayBaseUrl).not.toHaveBeenCalled();
	});

	it("does not throw when no applier is wired", async () => {
		const handler = registerWith(baseSettings, undefined);

		await expect(
			handler(
				{},
				{
					patch: {
						phoneBridge: { relayBaseUrl: "wss://relay.example.com" },
					},
				},
			),
		).resolves.toEqual(baseSettings);
	});
});

describe("registerIpcHandlers settings:write with the real SettingsService", () => {
	let dir: string;
	let settingsPath: string;
	let legacyPath: string;

	beforeEach(() => {
		handlers.clear();
		handleMock.mockClear();
		getAllWindowsMock.mockReset();
		dir = mkdtempSync(join(tmpdir(), "ipc-settings-"));
		settingsPath = join(dir, "settings.json");
		legacyPath = join(dir, "workspace-state.json");
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	const failingRenameOnce = (): PersistenceFsAdapter => {
		let failed = false;
		return {
			mkdir,
			writeFile,
			unlink,
			rename: (async (...args: Parameters<typeof rename>) => {
				if (!failed) {
					failed = true;
					throw new Error("rename failed");
				}
				return rename(...args);
			}) as typeof rename,
		};
	};

	type Applier = Pick<XbpBridgeController, "applyRelayBaseUrl" | "reconcile">;

	const registerWithRealSettings = async (
		fsOverrides?: PersistenceFsAdapter,
		makeApplier?: (settingsService: SettingsService) => Applier,
	) => {
		// Seed with a plain service so only later writes see the injected fs.
		await new SettingsService(settingsPath, legacyPath).readState();
		const settingsService = new SettingsService(
			settingsPath,
			legacyPath,
			fsOverrides,
		);
		await settingsService.readState();
		const send = vi.fn();
		getAllWindowsMock.mockReturnValue([
			{
				isDestroyed: () => false,
				webContents: { isDestroyed: () => false, send },
			},
		]);
		const applier = makeApplier?.(settingsService) ?? {
			applyRelayBaseUrl: vi.fn(),
			reconcile: vi.fn(async () => {}),
		};
		registerIpcHandlers(
			{
				isDestroyed: () => false,
				webContents: { isDestroyed: () => false, send: vi.fn() },
			} as never,
			{
				workspacePersistence: {
					readState: vi.fn(),
					writeState: vi.fn(),
				} as never,
				settingsService,
				workspaceRegistry: { register: vi.fn(), get: vi.fn() } as never,
				worktreeService: worktreeServiceInstance as never,
				getPhoneBridgeApplier: () => applier,
				review: {
					service: {
						onChange: vi.fn(() => () => {}),
						removeByWorktree: vi.fn(),
						listByWorktree: vi.fn(() => []),
						create: vi.fn(),
						markAddressed: vi.fn(),
						reopen: vi.fn(),
						delete: vi.fn(),
						rebaseWorktreeIds: vi.fn(),
					},
					mcpStatus: { port: null, bindError: null, getUrl: () => null },
					worktreePathResolver: { resolve: vi.fn(), refresh: vi.fn() },
				} as never,
				getCortexEnabled: () => false,
				resolveCortexBinary: async () => null,
			},
		);
		const handler = handlers.get("settings:write")!;
		const write = (patch: unknown) =>
			handler({}, { patch }) as Promise<PersistedSettingsV1>;
		return { write, send, applier, settingsService };
	};

	it("failed enable, then unrelated write: nothing leaks (AC 7)", async () => {
		const { write, send, applier } =
			await registerWithRealSettings(failingRenameOnce());

		await expect(write({ phoneBridge: { enabled: true } })).rejects.toThrow();
		expect(send).not.toHaveBeenCalled();
		expect(applier.reconcile).not.toHaveBeenCalled();

		const returned = await write({ theme: "dark" });

		expect(returned.phoneBridge.enabled).toBe(false);
		expect(send).toHaveBeenLastCalledWith("settings:changed", returned);
		expect(applier.reconcile).not.toHaveBeenCalled();
		expect(
			JSON.parse(readFileSync(settingsPath, "utf8")).phoneBridge.enabled,
		).toBe(false);
		const fresh = new SettingsService(settingsPath, legacyPath);
		expect((await fresh.readState()).settings.phoneBridge.enabled).toBe(false);
	});

	it("returns and broadcasts the last saved state, not the handler's own merge", async () => {
		let releaseReconcile!: () => void;
		const { write, send } = await registerWithRealSettings(undefined, () => ({
			applyRelayBaseUrl: vi.fn(),
			reconcile: vi.fn(
				() =>
					new Promise<void>((resolve) => {
						releaseReconcile = resolve;
					}),
			),
		}));

		const enable = write({ phoneBridge: { enabled: true } });
		await vi.waitFor(() => expect(releaseReconcile).toBeDefined());
		// Saved after the enable's own merge, while it waits for the bridge.
		await write({ theme: "dark" });
		releaseReconcile();
		const returned = await enable;

		expect(returned).toMatchObject({
			theme: "dark",
			phoneBridge: { enabled: true },
		});
		expect(send).toHaveBeenLastCalledWith("settings:changed", returned);
		expect(returned).toEqual(JSON.parse(readFileSync(settingsPath, "utf8")));
	});

	/**
	 * A fake bridge service driven by the real controller. Each setEnabled call
	 * waits until the test releases it; the enabled flag follows on release,
	 * the way the real service reports it once the start or stop has finished.
	 */
	const heldBridge = () => {
		const state = { enabled: false, residual: false };
		const calls: Array<{ value: boolean; release: () => void }> = [];
		const service = {
			getStatus: vi.fn(() => ({
				enabled: state.enabled,
				listening: state.enabled || state.residual,
				residualListener: state.residual,
			})),
			setEnabled: vi.fn(
				(value: boolean) =>
					new Promise<void>((resolve) => {
						calls.push({
							value,
							release: () => {
								state.enabled = value;
								resolve();
							},
						});
					}),
			),
			applyRelayBaseUrl: vi.fn(),
			closeResidualListener: vi.fn(async () => !state.residual),
			stop: vi.fn(async () => {
				state.enabled = false;
			}),
		};
		const onError = vi.fn();
		const requested = (index: number, value: boolean) =>
			vi.waitFor(() => {
				expect(calls[index]?.value).toBe(value);
				return calls[index]!;
			});
		const makeApplier = (settingsService: SettingsService) =>
			createXbpBridgeController({
				options: {} as never,
				getSaved: () => settingsService.lastSaved().phoneBridge,
				onError,
				createService: () => service as unknown as XbpHostService,
			});
		return { state, service, calls, onError, requested, makeApplier };
	};

	const track = <T>(promise: Promise<T>) => {
		const tracked = { settled: false, promise };
		void promise.then(
			() => {
				tracked.settled = true;
			},
			() => {
				tracked.settled = true;
			},
		);
		return tracked;
	};

	const flushMacrotask = () => new Promise<void>((r) => setTimeout(r, 0));

	const sentSnapshots = (send: ReturnType<typeof vi.fn>) =>
		send.mock.calls
			.filter(([channel]) => channel === "settings:changed")
			.map(([, snapshot]) => snapshot as PersistedSettingsV1);

	const readFile = () =>
		JSON.parse(readFileSync(settingsPath, "utf8")) as PersistedSettingsV1;

	it("interleaving 1: enable held, disable saved, unrelated write returns at once, start then stop released (AC 3, 9)", async () => {
		const bridge = heldBridge();
		const { write, send } = await registerWithRealSettings(
			undefined,
			bridge.makeApplier,
		);

		const enable = track(write({ phoneBridge: { enabled: true } }));
		const start = await bridge.requested(0, true);
		const disable = track(write({ phoneBridge: { enabled: false } }));
		// Does not wait for the held start.
		await expect(write({ theme: "dark" })).resolves.toMatchObject({
			theme: "dark",
		});
		await flushMacrotask();
		expect(enable.settled).toBe(false);
		expect(disable.settled).toBe(false);

		start.release();
		const stop = await bridge.requested(1, false);
		await flushMacrotask();
		expect(enable.settled).toBe(false);
		expect(disable.settled).toBe(false);

		stop.release();
		await Promise.all([enable.promise, disable.promise]);

		expect(bridge.service.getStatus().enabled).toBe(false);
		expect(bridge.service.setEnabled.mock.calls).toEqual([[true], [false]]);
		const file = readFile();
		expect(file).toMatchObject({
			theme: "dark",
			phoneBridge: { enabled: false },
		});
		const sent = sentSnapshots(send);
		const firstOff = sent.findIndex((s) => s.phoneBridge.enabled === false);
		expect(firstOff).toBeGreaterThanOrEqual(0);
		expect(
			sent.slice(firstOff).every((s) => s.phoneBridge.enabled === false),
		).toBe(true);
		expect(sent.at(-1)).toEqual(file);
		expect(await enable.promise).toEqual(file);
		expect(await disable.promise).toEqual(file);
	});

	it("interleaving 2: disable held, enable saved last → bridge started, file and last broadcast on", async () => {
		const bridge = heldBridge();
		const { write, send, settingsService } = await registerWithRealSettings(
			undefined,
			bridge.makeApplier,
		);
		const firstEnable = write({ phoneBridge: { enabled: true } });
		(await bridge.requested(0, true)).release();
		await firstEnable;
		const sentBeforeToggles = sentSnapshots(send).length;

		const disable = track(write({ phoneBridge: { enabled: false } }));
		const stop = await bridge.requested(1, false);
		const enable = track(write({ phoneBridge: { enabled: true } }));
		// The enable must be saved while the stop is still held.
		await vi.waitFor(() =>
			expect(settingsService.lastSaved().phoneBridge.enabled).toBe(true),
		);
		await flushMacrotask();
		expect(disable.settled).toBe(false);
		expect(enable.settled).toBe(false);

		stop.release();
		const start = await bridge.requested(2, true);
		await flushMacrotask();
		expect(disable.settled).toBe(false);
		expect(enable.settled).toBe(false);

		start.release();
		await Promise.all([disable.promise, enable.promise]);

		expect(bridge.service.getStatus().enabled).toBe(true);
		// Initial start, the held stop, then the start for the last saved value.
		expect(bridge.service.setEnabled.mock.calls).toEqual([
			[true],
			[false],
			[true],
		]);
		const file = readFile();
		expect(file.phoneBridge.enabled).toBe(true);
		// Both toggle handlers broadcast only after the enable was saved, so
		// nothing sent after the off write may be off — the disable handler's
		// own broadcast included.
		const sentAfterToggles = sentSnapshots(send).slice(sentBeforeToggles);
		expect(sentAfterToggles).toHaveLength(2);
		expect(sentAfterToggles.every((s) => s.phoneBridge.enabled === true)).toBe(
			true,
		);
		for (const snapshot of sentAfterToggles) expect(snapshot).toEqual(file);
		expect(await disable.promise).toEqual(file);
		expect(await enable.promise).toEqual(file);
	});

	it("a start failure does not reject the write; setting saved on (AC 8)", async () => {
		const bridge = heldBridge();
		const startError = new Error("EADDRINUSE");
		// The real service stays enabled after a failed start and records the error.
		bridge.service.setEnabled.mockImplementationOnce(async () => {
			bridge.state.enabled = true;
			throw startError;
		});
		const { write, send } = await registerWithRealSettings(
			undefined,
			bridge.makeApplier,
		);

		const returned = await write({ phoneBridge: { enabled: true } });

		expect(returned.phoneBridge.enabled).toBe(true);
		expect(readFile().phoneBridge.enabled).toBe(true);
		expect(send).toHaveBeenLastCalledWith("settings:changed", returned);
		expect(bridge.onError).toHaveBeenCalledWith("start", startError);
		expect(bridge.service.getStatus().enabled).toBe(true);
	});

	it("persistently failing stop: disable resolves and broadcasts enabled false; a following unrelated write and a following enable both resolve (AC 16)", async () => {
		const bridge = heldBridge();
		const { write, send } = await registerWithRealSettings(
			undefined,
			bridge.makeApplier,
		);
		const firstEnable = write({ phoneBridge: { enabled: true } });
		(await bridge.requested(0, true)).release();
		await firstEnable;

		// Every stop fails and leaves the listener open; a start with the
		// leftover listener still open fails too, as the real service does.
		const stopError = new Error("close failed");
		bridge.service.setEnabled.mockImplementation(async (value: boolean) => {
			bridge.state.enabled = value;
			if (!value) {
				bridge.state.residual = true;
				throw stopError;
			}
			if (bridge.state.residual) throw new Error("listener still open");
		});
		bridge.service.setEnabled.mockClear();

		const disabled = await write({ phoneBridge: { enabled: false } });
		expect(disabled.phoneBridge.enabled).toBe(false);
		expect(send).toHaveBeenLastCalledWith("settings:changed", disabled);
		expect(readFile().phoneBridge.enabled).toBe(false);
		expect(bridge.service.getStatus()).toMatchObject({
			enabled: false,
			listening: true,
			residualListener: true,
		});
		expect(bridge.onError).toHaveBeenCalledWith("stop", stopError);
		expect(bridge.service.setEnabled.mock.calls).toEqual([[false]]);
		expect(bridge.service.closeResidualListener).toHaveBeenCalledTimes(1);

		await expect(write({ theme: "dark" })).resolves.toMatchObject({
			theme: "dark",
			phoneBridge: { enabled: false },
		});
		// No further stop attempt for that change.
		expect(bridge.service.setEnabled.mock.calls).toEqual([[false]]);

		const enabled = await write({ phoneBridge: { enabled: true } });
		expect(enabled.phoneBridge.enabled).toBe(true);
		expect(readFile().phoneBridge.enabled).toBe(true);
		expect(send).toHaveBeenLastCalledWith("settings:changed", enabled);
		expect(bridge.service.setEnabled.mock.calls).toEqual([[false], [true]]);
		expect(bridge.service.getStatus()).toMatchObject({
			enabled: true,
			residualListener: true,
		});
	});

	it("a patch carrying both enabled and relayBaseUrl applies the relay URL before reconciling", async () => {
		const applier = {
			applyRelayBaseUrl: vi.fn(),
			reconcile: vi.fn(async () => {}),
		};
		const { write } = await registerWithRealSettings(undefined, () => applier);

		await write({
			phoneBridge: { enabled: true, relayBaseUrl: "wss://relay.example.com" },
		});

		expect(applier.applyRelayBaseUrl).toHaveBeenCalledTimes(1);
		expect(applier.applyRelayBaseUrl).toHaveBeenCalledWith(
			"wss://relay.example.com",
		);
		expect(applier.reconcile).toHaveBeenCalledTimes(1);
		expect(applier.applyRelayBaseUrl.mock.invocationCallOrder[0]).toBeLessThan(
			applier.reconcile.mock.invocationCallOrder[0],
		);
	});

	it("a patch without phoneBridge.enabled never calls reconcile", async () => {
		const applier = {
			applyRelayBaseUrl: vi.fn(),
			reconcile: vi.fn(async () => {}),
		};
		const { write } = await registerWithRealSettings(undefined, () => applier);

		await write({ phoneBridge: { relayBaseUrl: "wss://relay.example.com" } });
		await write({ phoneBridge: { pushWakeEnabled: false } });
		await write({ theme: "dark" });

		expect(applier.applyRelayBaseUrl).toHaveBeenCalledTimes(2);
		expect(applier.reconcile).not.toHaveBeenCalled();
	});
});
