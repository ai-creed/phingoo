import { describe, it, expect, vi, beforeEach } from "vitest";
import {
	render,
	screen,
	fireEvent,
	waitFor,
	act,
} from "@testing-library/react";

const hoisted = vi.hoisted(() => ({
	gate: vi.fn(),
	onOpen: null as ((t: unknown) => void) | null,
	focusSignal: 0,
	history: null as { size(wt: string): number } | null,
}));

vi.mock("../../../src/features/viewer/inline-editor-registry", async () => ({
	...(await vi.importActual<
		typeof import("../../../src/features/viewer/inline-editor-registry")
	>("../../../src/features/viewer/inline-editor-registry")),
	runInlineEditorDirtyGate: hoisted.gate,
	hasInlineEditorsRegistered: () => true,
}));

vi.mock("../../../src/features/terminals/components/TerminalPane", () => ({
	TerminalPane: () => null,
}));
vi.mock("../../../src/app/components/TerminalPanel", () => ({
	TerminalPanel: (props: {
		onOpenTerminalLink?: (t: unknown) => void;
		terminalFocusSignal: number;
		panelVisible: boolean;
	}) => {
		if (props.panelVisible) {
			hoisted.onOpen = props.onOpenTerminalLink ?? null;
			hoisted.focusSignal = props.terminalFocusSignal;
		}
		return null;
	},
}));

vi.mock("@monaco-editor/react", () => ({
	__esModule: true,
	default: () => <div data-testid="monaco" />,
}));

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
			const history = new NavHistory({ capacity: 50 });
			hoisted.history = history;
			setNavRouter(new NavRouter({ ...deps, history }));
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
		openForEdit: vi.fn(),
		readImage: vi.fn(),
		save: vi.fn(),
	},
	git: {
		listChanges: vi.fn().mockResolvedValue([]),
		readDiff: vi.fn().mockResolvedValue(null),
		readSummary: vi.fn(),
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
	events: { onOpenInstallModal: vi.fn(() => vi.fn()) },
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
		setEditorDirty: vi.fn(() => Promise.resolve()),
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
import {
	files,
	git,
	workspace,
	repository,
} from "../../../src/lib/desktop-client";

const mockOpenRepository = vi.mocked(workspace.openRepository);
const mockListWorktrees = vi.mocked(repository.listWorktrees);
const readSummary = vi.mocked(git.readSummary);

type Status = "M" | "A" | "D" | "R" | "??";
const summary = (changed: Array<{ path: string; status: Status }>) => ({
	branchName: "main",
	isDirty: changed.length > 0,
	changedFileCount: changed.length,
	changedFiles: changed,
	recentCommits: [],
});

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
	await waitFor(() => expect(hoisted.onOpen).not.toBeNull());
}

const presentationOf = () =>
	document.querySelector(".shell-work-area")!.getAttribute("data-presentation");
const selectedTab = () =>
	screen
		.getAllByRole("tab")
		.find((tab) => tab.getAttribute("aria-selected") === "true")
		?.textContent?.match(/Files|Changes|Commits/)?.[0];

function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((r) => {
		resolve = r;
	});
	return { promise, resolve };
}

const click = async (relativePath: string, line: number | null = null) => {
	await act(async () => {
		hoisted.onOpen?.({ relativePath, line, column: null });
	});
};

beforeEach(() => {
	vi.clearAllMocks();
	mockListWorktrees.mockReset();
	hoisted.gate.mockReset();
	hoisted.gate.mockResolvedValue("proceed");
	hoisted.onOpen = null;
	// jsdom has no layout engine and does not implement scrollIntoView.
	Element.prototype.scrollIntoView = vi.fn();
	readSummary.mockResolvedValue(
		summary([{ path: "src/index.ts", status: "M" }]),
	);
	vi.mocked(files.read).mockResolvedValue({
		ok: true,
		view: { path: "README.md", content: "# Hi\n", language: "markdown" },
	});
	vi.mocked(files.openForEdit).mockResolvedValue({
		ok: true,
		content: "# Hi\n",
		mtimeMs: 1,
	});
});

describe("App terminal link open handler", () => {
	it("opens nothing when the dirty gate answers cancel", async () => {
		await loadRepository();
		hoisted.gate.mockResolvedValue("cancel");
		await click("src/index.ts", 3);
		expect(hoisted.gate).toHaveBeenCalledTimes(1);
		expect(presentationOf()).toBe("closed");
	});

	it("asks the dirty gate after the change list is read, so text typed during the read is checked", async () => {
		await loadRepository();
		const read = deferred<ReturnType<typeof summary>>();
		readSummary.mockReturnValue(read.promise);
		hoisted.gate.mockResolvedValue("cancel");
		await click("src/index.ts", 3);
		expect(hoisted.gate).not.toHaveBeenCalled();
		await act(async () => {
			read.resolve(summary([{ path: "src/index.ts", status: "M" }]));
		});
		expect(hoisted.gate).toHaveBeenCalledTimes(1);
		expect(presentationOf()).toBe("closed");
	});

	it("a slow earlier click does not replace the file a later click opened", async () => {
		await loadRepository();
		const slow = deferred<ReturnType<typeof summary>>();
		readSummary.mockReturnValueOnce(slow.promise);
		await click("src/index.ts", 1);
		await click("README.md", 1);
		await waitFor(() => expect(selectedTab()).toBe("Files"));
		await act(async () => {
			slow.resolve(summary([{ path: "src/index.ts", status: "M" }]));
		});
		expect(selectedTab()).toBe("Files");
	});

	it("a click is dropped when the user picks something else while it is being read", async () => {
		await loadRepository();
		await click("README.md", 1);
		await waitFor(() => expect(selectedTab()).toBe("Files"));
		const slow = deferred<ReturnType<typeof summary>>();
		readSummary.mockReturnValueOnce(slow.promise);
		await click("src/index.ts", 1);
		fireEvent.click(screen.getByRole("tab", { name: /Commits/ }));
		await waitFor(() => expect(selectedTab()).toBe("Commits"));
		await act(async () => {
			slow.resolve(summary([{ path: "src/index.ts", status: "M" }]));
		});
		expect(selectedTab()).toBe("Commits");
	});

	it("open handler refreshes the summary first", async () => {
		await loadRepository();
		// Cached summary lists only src/index.ts; the click-time summary adds new.ts.
		readSummary.mockClear();
		readSummary.mockResolvedValue(
			summary([
				{ path: "src/index.ts", status: "M" },
				{ path: "new.ts", status: "M" },
			]),
		);
		await click("new.ts", 2);
		expect(readSummary).toHaveBeenCalledTimes(1);
		await waitFor(() => expect(selectedTab()).toBe("Changes"));
		expect(presentationOf()).toBe("split");
	});

	it.each(["M", "A", "D", "R", "??"] as const)(
		"status %s routes to Changes",
		async (status) => {
			await loadRepository();
			readSummary.mockResolvedValue(summary([{ path: "x.ts", status }]));
			await click("x.ts");
			await waitFor(() => expect(selectedTab()).toBe("Changes"));
		},
	);

	it("an unchanged file routes to Files", async () => {
		await loadRepository();
		await click("README.md", 1);
		await waitFor(() => expect(selectedTab()).toBe("Files"));
		expect(presentationOf()).toBe("split");
	});

	it("falls back to the cached change list when readSummary rejects", async () => {
		await loadRepository();
		readSummary.mockRejectedValue(new Error("boom"));
		await click("src/index.ts", 1);
		await waitFor(() => expect(selectedTab()).toBe("Changes"));
		expect(presentationOf()).toBe("split");
	});

	it("the same file goes through the gate too", async () => {
		await loadRepository();
		await click("README.md");
		await waitFor(() => expect(selectedTab()).toBe("Files"));
		fireEvent.click(await screen.findByRole("button", { name: "Edit source" }));
		await screen.findByTestId("monaco");
		expect(screen.getByRole("button", { name: "Edit source" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);

		hoisted.gate.mockClear();
		hoisted.gate.mockResolvedValue("cancel");
		await click("README.md");
		expect(hoisted.gate).toHaveBeenCalledTimes(1);
		expect(screen.getByRole("button", { name: "Edit source" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		expect(screen.getByTestId("monaco")).toBeInTheDocument();

		hoisted.gate.mockResolvedValue("proceed");
		await click("README.md");
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Preview" })).toHaveAttribute(
				"aria-pressed",
				"true",
			),
		);
		expect(screen.queryByTestId("monaco")).toBeNull();
	});

	it("does not touch nav history or the terminal focus signal", async () => {
		await loadRepository();
		const focusBefore = hoisted.focusSignal;
		await click("README.md", 1);
		await click("src/index.ts", 1);
		await waitFor(() => expect(selectedTab()).toBe("Changes"));
		expect(hoisted.history?.size("wt1")).toBe(0);
		expect(hoisted.focusSignal).toBe(focusBefore);
	});
});
