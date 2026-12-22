import { describe, it, expect, vi, beforeEach } from "vitest";
import {
	render,
	screen,
	fireEvent,
	waitFor,
	act,
} from "@testing-library/react";

const gate = vi.hoisted(() => vi.fn());
vi.mock("../../../src/features/viewer/inline-editor-registry", async () => ({
	...(await vi.importActual<
		typeof import("../../../src/features/viewer/inline-editor-registry")
	>("../../../src/features/viewer/inline-editor-registry")),
	runInlineEditorDirtyGate: gate,
	hasInlineEditorsRegistered: () => true,
}));

vi.mock("../../../src/features/terminals/components/TerminalPane", () => ({
	TerminalPane: () => null,
}));
vi.mock("../../../src/app/components/TerminalPanel", () => ({
	TerminalPanel: () => null,
}));

// The tracked-files list is virtualised; jsdom has no layout to window it.
vi.mock("@tanstack/react-virtual", () => ({
	useVirtualizer: (options: { count: number }) => ({
		getTotalSize: () => options.count * 28,
		getVirtualItems: () =>
			Array.from({ length: options.count }, (_, i) => ({
				index: i,
				start: i * 28,
				size: 28,
				key: String(i),
			})),
		scrollToIndex: () => {},
		measureElement: () => 0,
	}),
}));

// Monaco cannot load in jsdom; build the real router over the same deps App passes.
vi.mock("../../../src/features/code-nav/monaco/register", async () => {
	const { NavRouter } =
		await import("../../../src/features/code-nav/nav/nav-router");
	const { NavHistory } =
		await import("../../../src/features/code-nav/nav/nav-history");
	const { setNavRouter } =
		await import("../../../src/features/code-nav/nav/router-singleton");
	return {
		registerCodeNavProviders: (deps: {
			dispatch: (action: unknown) => void;
			toast: (message: string) => void;
			getActive: () => never;
			confirmLeave: (file: string) => Promise<"proceed" | "cancel">;
		}) => {
			setNavRouter(
				new NavRouter({ ...deps, history: new NavHistory({ capacity: 50 }) }),
			);
			return () => setNavRouter(null);
		},
	};
});

vi.mock("../../../src/lib/desktop-client", () => ({
	repository: {
		listWorktrees: vi.fn(),
		pickRoot: vi.fn(),
		previewCreateWorktree: vi.fn(),
		createWorktree: vi.fn(),
		previewRemoveWorktree: vi.fn(),
		removeWorktree: vi.fn(),
	},
	terminals: {
		create: vi.fn(),
		sendInput: vi.fn(),
		resize: vi.fn(),
		stop: vi.fn(),
		list: vi.fn().mockResolvedValue([]),
		onWatchState: vi.fn(() => () => {}),
		getWatchState: vi.fn(() => Promise.resolve(null)),
		onOutput: vi.fn(() => vi.fn()),
		onExit: vi.fn(() => vi.fn()),
		onState: vi.fn(() => vi.fn()),
		onError: vi.fn(() => vi.fn()),
	},
	agentPtys: {
		upsert: vi.fn().mockResolvedValue(undefined),
		remove: vi.fn().mockResolvedValue(undefined),
		rebindIntent: vi.fn().mockResolvedValue(undefined),
		rebindCancel: vi.fn().mockResolvedValue(undefined),
	},
	files: {
		list: vi.fn().mockResolvedValue([]),
		listScoped: vi.fn().mockResolvedValue([]),
		listWorktree: vi
			.fn()
			.mockResolvedValue([{ path: "src/index.ts", isDirectory: false }]),
		read: vi.fn(),
	},
	git: {
		listChanges: vi.fn().mockResolvedValue([]),
		readDiff: vi.fn(),
		readSummary: vi.fn().mockResolvedValue({
			branchName: "main",
			isDirty: true,
			changedFileCount: 1,
			changedFiles: [{ path: "src/index.ts", status: "M" }],
			recentCommits: [],
		}),
		readCommitHistory: vi
			.fn()
			.mockResolvedValue({ mergeTargetRef: null, entries: [] }),
		readCommitDetail: vi.fn().mockResolvedValue(null),
		getRemoteStatus: vi
			.fn()
			.mockResolvedValue({ hasRemote: false, ahead: 0, behind: 0 }),
	},
	workspace: {
		openRepository: vi.fn(),
		readRestoreState: vi.fn().mockResolvedValue({
			version: 2,
			restorePreference: "prompt",
			activeWorkspaceId: null,
			workspaceOrder: [],
			workspaces: [],
		}),
		writeRestoreState: vi.fn(),
		onOpenPicker: vi.fn(() => vi.fn()),
	},
	diagnostics: {
		logShellEvent: vi.fn(() => Promise.resolve()),
		logAttentionEvent: vi.fn(),
		getAgentAttentionStatus: vi.fn(() =>
			Promise.resolve({ mode: "off", logsDir: "" }),
		),
	},
	system: {
		onUpdateAvailable: vi.fn(() => vi.fn()),
		onUpdateDownloaded: vi.fn(() => vi.fn()),
		onUpdateError: vi.fn(() => vi.fn()),
		installUpdate: vi.fn(() => Promise.resolve()),
		openExternal: vi.fn(() => Promise.resolve()),
	},
	reviewComments: {
		list: vi.fn().mockResolvedValue({ comments: [] }),
		create: vi.fn().mockResolvedValue({}),
		markAddressed: vi.fn().mockResolvedValue({}),
		reopen: vi.fn().mockResolvedValue({}),
		delete: vi.fn().mockResolvedValue({}),
		rebaseWorktreeIds: vi.fn().mockResolvedValue({}),
		onChanged: vi.fn(() => vi.fn()),
	},
	events: {
		onOpenInstallModal: vi.fn(() => vi.fn()),
	},
	noteBridge: {
		onRequest: vi.fn(() => vi.fn()),
		sendReply: vi.fn(),
		sendReady: vi.fn(),
		sendGoodbye: vi.fn(),
	},
	agentAttentionBridge: {
		onRequest: vi.fn(() => vi.fn()),
		sendReply: vi.fn(),
		sendReady: vi.fn(),
		sendGoodbye: vi.fn(),
	},
	agentInstall: {
		listProviders: vi.fn().mockResolvedValue({
			providers: [],
			mcp: { port: null, bindError: null },
		}),
		install: vi.fn().mockResolvedValue({ results: [] }),
		uninstall: vi.fn().mockResolvedValue({ results: [] }),
	},
	app: {
		setEditorDirty: vi.fn(),
		confirmClose: vi.fn(),
		onRequestClose: vi.fn(() => () => {}),
	},
	plugins: {
		list: vi.fn().mockResolvedValue([]),
		setEnabled: vi.fn().mockResolvedValue([]),
		reprobe: vi.fn().mockResolvedValue([]),
		agentClis: vi.fn().mockResolvedValue({
			claude: { kind: "available", path: "/usr/bin/claude", version: "1.0.0" },
			codex: { kind: "not-found" },
		}),
		runWhisperCommand: vi.fn(),
		onStateChanged: vi.fn(() => vi.fn()),
		onWhisperStateChanged: vi.fn(() => vi.fn()),
		publishSamanthaSessionState: vi.fn(),
		onSamanthaHealth: vi.fn(() => vi.fn()),
		onSamanthaFocusWorktree: vi.fn(() => vi.fn()),
	},
}));

import { App } from "../../../src/app/App";
import { CommandRegistryProvider } from "../../../src/features/command-palette/components/CommandRegistryProvider";
import { detectPlatform } from "../../../src/app/shortcut-registry";
import { getNavRouter } from "../../../src/features/code-nav/nav/router-singleton";
import { workspace, repository } from "../../../src/lib/desktop-client";

const mockOpenRepository = vi.mocked(workspace.openRepository);
const mockListWorktrees = vi.mocked(repository.listWorktrees);

const worktrees = [
	{
		id: "wt1",
		repositoryId: "r1",
		branchName: "main",
		path: "/repo",
		label: "main",
		isMain: true,
	},
];

async function loadRepository() {
	mockOpenRepository.mockResolvedValueOnce({
		workspaceId: "r1",
		repository: {
			id: "r1",
			name: "test-repo",
			rootPath: "/repo",
			repoId: "repo-id-123",
		},
	});
	mockListWorktrees.mockResolvedValue(worktrees);
	render(<App />, { wrapper: CommandRegistryProvider });
	await waitFor(() =>
		expect(screen.getByLabelText("Repository path")).toBeInTheDocument(),
	);
	fireEvent.change(screen.getByLabelText("Repository path"), {
		target: { value: "/repo" },
	});
	fireEvent.click(screen.getByRole("button", { name: "Load" }));
	await waitFor(() =>
		expect(screen.getByTestId("review-chipbar")).toBeInTheDocument(),
	);
}

const presentationOf = () =>
	document.querySelector(".shell-work-area")!.getAttribute("data-presentation");

function chord(key: string, code: string) {
	const mac = detectPlatform() === "mac";
	fireEvent.keyDown(document.body, {
		key,
		code,
		metaKey: mac,
		ctrlKey: !mac,
	});
}

const keyJ = () => chord("j", "KeyJ");
const selectedTab = () =>
	screen
		.getAllByRole("tab")
		.find((tab) => tab.getAttribute("aria-selected") === "true")
		?.textContent?.match(/Files|Changes|Commits/)?.[0];

async function flush() {
	await act(async () => {});
}

describe("App mode shortcuts are gated", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockListWorktrees.mockReset();
		gate.mockReset();
	});

	it("leaves the mode alone when the gate cancels", async () => {
		await loadRepository();
		keyJ();
		await screen.findByTestId("review-expanded-portal");
		const before = selectedTab();
		gate.mockResolvedValue("cancel");

		chord("2", "Digit2");
		await flush();
		expect(selectedTab()).toBe(before);
		chord("3", "Digit3");
		await flush();
		expect(selectedTab()).toBe(before);
		chord("1", "Digit1");
		await flush();
		expect(selectedTab()).toBe(before);
		expect(gate).toHaveBeenCalledTimes(3);
	});

	it("applies the mode when the gate proceeds", async () => {
		await loadRepository();
		keyJ();
		await screen.findByTestId("review-expanded-portal");
		gate.mockResolvedValue("proceed");
		chord("2", "Digit2");
		await waitFor(() => expect(selectedTab()).toBe("Changes"));
	});

	it("keeps the viewer closed when the gate cancels the symbols shortcut", async () => {
		await loadRepository();
		gate.mockResolvedValue("cancel");
		chord("t", "KeyT");
		await flush();
		expect(gate).toHaveBeenCalledTimes(1);
		expect(presentationOf()).toBe("closed");
		expect(screen.queryByTestId("symbol-search-input")).toBeNull();
	});

	it("opens the symbol search when the gate proceeds", async () => {
		await loadRepository();
		gate.mockResolvedValue("proceed");
		chord("t", "KeyT");
		await screen.findByTestId("symbol-search-input");
		expect(presentationOf()).toBe("split");
	});

	it("keeps the viewer closed when the gate cancels the files chip", async () => {
		await loadRepository();
		gate.mockResolvedValue("cancel");
		fireEvent.click(await screen.findByTestId("review-chipbar-files"));
		await flush();
		expect(gate).toHaveBeenCalledTimes(1);
		expect(presentationOf()).toBe("closed");
	});

	it("opens the viewer when the gate proceeds on the files chip", async () => {
		await loadRepository();
		gate.mockResolvedValue("proceed");
		fireEvent.click(await screen.findByTestId("review-chipbar-files"));
		await waitFor(() => expect(presentationOf()).toBe("split"));
	});
});

describe("App confirmLeave", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockListWorktrees.mockReset();
		gate.mockReset();
		gate.mockResolvedValue("proceed");
	});

	const jump = (file: string) =>
		getNavRouter()!.navigate({
			workspaceId: "r1",
			worktreeId: "wt1",
			file,
			line: 1,
			column: 1,
			source: "definition",
		});

	it("answers proceed without asking for the file already shown in Files mode", async () => {
		await loadRepository();
		await waitFor(() => expect(getNavRouter()).not.toBeNull());
		await act(async () => {
			await jump("src/index.ts");
		});
		gate.mockClear();

		await act(async () => {
			await jump("src/index.ts");
		});
		expect(gate).not.toHaveBeenCalled();
	});

	it("returns the gate's answer for another file", async () => {
		await loadRepository();
		await waitFor(() => expect(getNavRouter()).not.toBeNull());
		await act(async () => {
			await jump("src/index.ts");
		});
		gate.mockClear();

		await act(async () => {
			await jump("src/other.ts");
		});
		expect(gate).toHaveBeenCalledTimes(1);
	});

	it("returns the gate's answer in Changes mode even for the same file", async () => {
		await loadRepository();
		await waitFor(() => expect(getNavRouter()).not.toBeNull());
		await act(async () => {
			await jump("src/index.ts");
		});
		chord("2", "Digit2");
		await waitFor(() => expect(selectedTab()).toBe("Changes"));
		gate.mockClear();

		await act(async () => {
			await jump("src/index.ts");
		});
		expect(gate).toHaveBeenCalledTimes(1);
	});
});
