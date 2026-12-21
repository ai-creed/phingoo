import { describe, it, expect, vi, beforeEach } from "vitest";
import {
	render,
	screen,
	fireEvent,
	waitFor,
	within,
	act,
} from "@testing-library/react";

const { panelProps } = vi.hoisted(() => ({
	panelProps: [] as Array<{
		panelVisible: boolean;
		companion?: boolean;
		suppressAutoFocus?: boolean;
	}>,
}));

vi.mock("../../../src/features/terminals/components/TerminalPane", () => ({
	TerminalPane: () => null,
}));

vi.mock("../../../src/app/components/TerminalPanel", () => ({
	TerminalPanel: (props: (typeof panelProps)[number]) => {
		panelProps.push({
			panelVisible: props.panelVisible,
			companion: props.companion,
			suppressAutoFocus: props.suppressAutoFocus,
		});
		return null;
	},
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

const symbolRows = vi.hoisted(() => [
	{
		id: 1,
		qualified_name: "foo",
		bare_name: "foo",
		file: "src/foo.ts",
		line: 12,
		exported: 1,
		is_default: 0,
		is_declaration_only: 0,
		col: 5,
		end_line: 12,
		end_col: 8,
	},
]);
vi.mock("../../../src/features/code-nav/palette/use-symbol-search.js", () => ({
	useSymbolSearch: (ref: unknown) => ({
		results: ref ? symbolRows : [],
		loading: false,
		error: null,
	}),
}));
vi.mock(
	"../../../src/features/code-nav/palette/use-worktree-status.js",
	() => ({
		useWorktreeStatus: (ref: unknown) =>
			ref
				? {
						available: true,
						ready: true,
						reason: null,
						dirtyAtIndex: false,
						sourceFingerprint: null,
						sourceIndexedAt: null,
					}
				: null,
	}),
);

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
	{
		id: "wt2",
		repositoryId: "r1",
		branchName: "feature-a",
		path: "/repo-a",
		label: "feature-a",
		isMain: false,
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

const workArea = () => document.querySelector(".shell-work-area")!;
const presentationOf = () => workArea().getAttribute("data-presentation");

function keyJ() {
	const mac = detectPlatform() === "mac";
	fireEvent.keyDown(document.body, {
		key: "j",
		code: "KeyJ",
		metaKey: mac,
		ctrlKey: !mac,
	});
}

function keyP() {
	const mac = detectPlatform() === "mac";
	fireEvent.keyDown(document.body, {
		key: mac ? "p" : "P",
		code: "KeyP",
		metaKey: mac,
		ctrlKey: !mac,
		shiftKey: !mac,
	});
}

/** Leaves the viewer closed with viewerFull true: open, go Full, close with the shortcut. */
async function closedWithFullSet() {
	keyJ();
	await screen.findByTestId("review-expanded-portal");
	fireEvent.click(screen.getByRole("button", { name: "Full view" }));
	await waitFor(() => expect(presentationOf()).toBe("full"));
	keyJ();
	await waitFor(() => expect(presentationOf()).toBe("closed"));
}

async function expectOpenSplit() {
	await waitFor(() => expect(presentationOf()).toBe("split"));
	expect(screen.getByTestId("review-expanded-portal")).toBeInTheDocument();
}

describe("App companion viewer open paths", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mockListWorktrees.mockReset();
		panelProps.length = 0;
	});

	it("⌘J opens the split with viewerFull false", async () => {
		await loadRepository();
		await closedWithFullSet();
		keyJ();
		await expectOpenSplit();
	});

	it("N changed chip opens the split with viewerFull false", async () => {
		await loadRepository();
		await closedWithFullSet();
		fireEvent.click(
			await screen.findByRole("button", { name: /1 changed files/ }),
		);
		await expectOpenSplit();
	});

	it("REVIEW bar button opens the split with viewerFull false", async () => {
		await loadRepository();
		await closedWithFullSet();
		fireEvent.click(
			within(screen.getByTestId("review-chipbar")).getByRole("button", {
				name: /^open review$/i,
			}),
		);
		await expectOpenSplit();
	});

	it("⌘P file pick opens the split with viewerFull false", async () => {
		await loadRepository();
		await closedWithFullSet();
		keyP();
		fireEvent.click(
			await screen.findByTestId("files-overlay-row-src/index.ts"),
		);
		await expectOpenSplit();
	});

	it("code-nav jump opens the split with viewerFull false", async () => {
		await loadRepository();
		await closedWithFullSet();
		await waitFor(() => expect(getNavRouter()).not.toBeNull());
		await act(async () => {
			await getNavRouter()!.navigate({
				workspaceId: "r1",
				worktreeId: "wt1",
				file: "src/index.ts",
				line: 3,
				column: 1,
				source: "definition",
			});
		});
		await expectOpenSplit();
	});

	it("⌘J closes an open viewer and leaves viewerFull", async () => {
		await loadRepository();
		await closedWithFullSet();
		keyJ();
		await expectOpenSplit();
		fireEvent.click(screen.getByRole("button", { name: "Full view" }));
		await waitFor(() => expect(presentationOf()).toBe("full"));
		keyJ();
		await waitFor(() => expect(presentationOf()).toBe("closed"));
		keyJ();
		await waitFor(() => expect(presentationOf()).toBe("split"));
	});

	it("App mounts one viewer when two sessions have viewerOpen", async () => {
		await loadRepository();
		keyJ();
		await screen.findByTestId("review-expanded-portal");
		const nav = screen.getByRole("navigation", { name: "Worktree sessions" });
		fireEvent.click(within(nav).getByRole("button", { name: /feature-a/i }));
		await waitFor(() => expect(presentationOf()).toBe("closed"));
		keyJ();
		await screen.findByTestId("review-expanded-portal");
		expect(screen.getAllByTestId("review-expanded-portal")).toHaveLength(1);
	});

	it("switching sessions does not change either session's viewerOpen", async () => {
		await loadRepository();
		keyJ();
		await screen.findByTestId("review-expanded-portal");
		const nav = screen.getByRole("navigation", { name: "Worktree sessions" });
		fireEvent.click(within(nav).getByRole("button", { name: /feature-a/i }));
		await waitFor(() => expect(presentationOf()).toBe("closed"));
		fireEvent.click(within(nav).getByRole("button", { name: /main/i }));
		await waitFor(() => expect(presentationOf()).toBe("split"));
	});

	it("App hides ReviewChipBar when open", async () => {
		await loadRepository();
		expect(screen.getByTestId("review-chipbar")).toBeInTheDocument();
		keyJ();
		await screen.findByTestId("review-expanded-portal");
		expect(screen.queryByTestId("review-chipbar")).not.toBeInTheDocument();
		keyJ();
		await waitFor(() =>
			expect(screen.getByTestId("review-chipbar")).toBeInTheDocument(),
		);
	});

	it("suppressAutoFocus by presentation", async () => {
		await loadRepository();
		const lastActive = () =>
			[...panelProps].reverse().find((p) => p.panelVisible)!;
		expect(lastActive().suppressAutoFocus).toBe(false);
		keyJ();
		await waitFor(() => expect(presentationOf()).toBe("split"));
		expect(lastActive()).toMatchObject({
			companion: true,
			suppressAutoFocus: false,
		});
		fireEvent.click(screen.getByRole("button", { name: "Full view" }));
		await waitFor(() => expect(presentationOf()).toBe("full"));
		expect(lastActive()).toMatchObject({
			companion: true,
			suppressAutoFocus: true,
		});
	});

	it("suppressAutoFocus is true in forced-full", async () => {
		class NarrowResizeObserver {
			constructor(private readonly cb: ResizeObserverCallback) {}
			observe(target: Element) {
				this.cb(
					[
						{
							target,
							contentRect: { width: 500 },
							contentBoxSize: [{ inlineSize: 500, blockSize: 400 }],
						} as unknown as ResizeObserverEntry,
					],
					this as unknown as ResizeObserver,
				);
			}
			unobserve() {}
			disconnect() {}
		}
		vi.stubGlobal("ResizeObserver", NarrowResizeObserver);
		try {
			await loadRepository();
			keyJ();
			await waitFor(() => expect(presentationOf()).toBe("forced-full"));
			const lastActive = [...panelProps].reverse().find((p) => p.panelVisible)!;
			expect(lastActive).toMatchObject({
				companion: true,
				suppressAutoFocus: true,
			});
			expect(screen.getByRole("button", { name: /full/i })).toBeDisabled();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	describe("Esc in the symbol search follows the presentation", () => {
		async function openSymbolSearch() {
			const mac = detectPlatform() === "mac";
			fireEvent.keyDown(document.body, {
				key: "t",
				code: "KeyT",
				metaKey: mac,
				ctrlKey: !mac,
			});
			const input = await screen.findByTestId("symbol-search-input");
			input.focus();
			return input;
		}

		it("voluntary Full: first Esc leaves Full, second closes", async () => {
			await loadRepository();
			const input = await openSymbolSearch();
			fireEvent.click(screen.getByRole("button", { name: "Full view" }));
			await waitFor(() => expect(presentationOf()).toBe("full"));

			fireEvent.keyDown(input, { key: "Escape" });
			await waitFor(() => expect(presentationOf()).toBe("split"));
			fireEvent.keyDown(input, { key: "Escape" });
			await waitFor(() => expect(presentationOf()).toBe("closed"));
		});

		it("picking a symbol with Enter navigates and keeps the split open", async () => {
			await loadRepository();
			await waitFor(() => expect(getNavRouter()).not.toBeNull());
			const navigate = vi.spyOn(getNavRouter()!, "navigate");
			const input = await openSymbolSearch();
			await waitFor(() => expect(presentationOf()).toBe("split"));
			await screen.findByText("foo");

			fireEvent.change(input, { target: { value: "foo" } });
			fireEvent.keyDown(input, { key: "Enter" });

			await waitFor(() =>
				expect(navigate).toHaveBeenCalledWith(
					expect.objectContaining({
						file: "src/foo.ts",
						line: 12,
						column: 5,
						source: "palette",
					}),
				),
			);
			// A close dispatched by the pick would land after this flush.
			await act(async () => {});
			expect(presentationOf()).toBe("split");
			expect(screen.getByTestId("review-expanded-portal")).toBeInTheDocument();
		});

		it("split: one Esc closes", async () => {
			await loadRepository();
			const input = await openSymbolSearch();
			await waitFor(() => expect(presentationOf()).toBe("split"));
			fireEvent.keyDown(input, { key: "Escape" });
			await waitFor(() => expect(presentationOf()).toBe("closed"));
		});
	});
});
