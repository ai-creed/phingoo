import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { pinRail, unpinRail } from "../helpers/pin-rail";
import {
	render,
	screen,
	fireEvent,
	waitFor,
	within,
} from "@testing-library/react";
import type { AutoRunJump } from "../../../shared/contracts/auto-runs";

let terminalIdCounter = 0;

const { terms, makeFakeTerm } = vi.hoisted(() => {
	type FakeTerm = { focus: ReturnType<typeof vi.fn> } & Record<string, unknown>;
	const terms = new Map<string, FakeTerm>();
	function makeFakeTerm(): FakeTerm {
		return {
			cols: 80,
			rows: 24,
			element: document.createElement("div"),
			buffer: { active: { viewportY: 0, baseY: 0, cursorY: 0 } },
			options: {} as Record<string, unknown>,
			onTitleChange: vi.fn(() => ({ dispose: vi.fn() })),
			attachCustomKeyEventHandler: vi.fn(),
			clear: vi.fn(),
			focus: vi.fn(),
			scrollToBottom: vi.fn(),
			scrollLines: vi.fn(),
			dispose: vi.fn(),
			_core: { viewport: { reset: vi.fn(), _ignoreNextScrollEvent: false } },
		};
	}
	return { terms, makeFakeTerm };
});

// The real registry builds xterm instances; swap only attach so the real
// TerminalPane and TerminalPanel run against a spy-able terminal.
vi.mock("../../../src/features/terminals/logic/terminal-registry", async () => {
	const actual = await vi.importActual<
		typeof import("../../../src/features/terminals/logic/terminal-registry")
	>("../../../src/features/terminals/logic/terminal-registry");
	const overrides: Record<string, unknown> = {
		attach: (sessionId: string, container: HTMLElement) => {
			let term = terms.get(sessionId);
			if (!term) {
				term = makeFakeTerm();
				terms.set(sessionId, term);
			}
			container.appendChild(term.element as HTMLElement);
			return {
				token: Symbol(sessionId),
				sessionId,
				term,
				fitAddon: {
					fit: vi.fn(),
					proposeDimensions: vi.fn(() => ({ cols: 80, rows: 24 })),
				},
				lastTitle: null,
				ensureSearchAddon: vi.fn(),
				whenMeasured: (run: () => void) => {
					run();
					return () => {};
				},
			};
		},
		detach: () => {},
		isCurrent: () => true,
	};
	const terminalRegistry = new Proxy(actual.terminalRegistry, {
		get(target, prop) {
			if (typeof prop === "string" && prop in overrides) {
				return overrides[prop];
			}
			const value = Reflect.get(target, prop);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	return { ...actual, terminalRegistry };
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
		create: vi.fn(() =>
			Promise.resolve({
				id: `term-${++terminalIdCounter}`,
				workspaceId: "r1",
				worktreeId: "wt1",
				cwd: "/repo",
				status: "running",
				exitCode: null,
			}),
		),
		sendInput: vi.fn(),
		resize: vi.fn(() => Promise.resolve()),
		stop: vi.fn(),
		notifyBlur: vi.fn(() => Promise.resolve()),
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
		listWorktree: vi.fn().mockResolvedValue([]),
		read: vi.fn(),
	},
	git: {
		listChanges: vi.fn().mockResolvedValue([]),
		readDiff: vi.fn(),
		readSummary: vi.fn().mockResolvedValue({
			branchName: "main",
			isDirty: false,
			changedFileCount: 0,
			changedFiles: [],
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
import { workspace, repository } from "../../../src/lib/desktop-client";

async function loadRepository() {
	vi.mocked(workspace.openRepository).mockResolvedValueOnce({
		workspaceId: "r1",
		repository: {
			id: "r1",
			name: "test-repo",
			rootPath: "/repo",
			repoId: "repo-id-123",
		},
	});
	vi.mocked(repository.listWorktrees).mockResolvedValue([
		{
			id: "wt1",
			repositoryId: "r1",
			branchName: "main",
			path: "/repo",
			label: "main",
			isMain: true,
		},
	]);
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

function keyJ() {
	const mac = detectPlatform() === "mac";
	fireEvent.keyDown(document.body, {
		key: "j",
		code: "KeyJ",
		metaKey: mac,
		ctrlKey: !mac,
	});
}

async function addShell() {
	const before = terms.size;
	fireEvent.click(screen.getByTestId("terminal-add-shell"));
	await waitFor(() => expect(terms.size).toBeGreaterThan(before));
}

const focusSpies = () => [...terms.values()].map((t) => t.focus);
const clearFocusSpies = () => focusSpies().forEach((spy) => spy.mockClear());
const totalFocusCalls = () =>
	focusSpies().reduce((sum, spy) => sum + spy.mock.calls.length, 0);

describe("App companion viewer focus", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.mocked(repository.listWorktrees).mockReset();
		terms.clear();
		terminalIdCounter = 0;
	});

	it("leaving Full keeps focus in the viewer", async () => {
		await loadRepository();
		await addShell();
		keyJ();
		await waitFor(() => expect(presentationOf()).toBe("split"));
		fireEvent.click(screen.getByRole("button", { name: "Full" }));
		await waitFor(() => expect(presentationOf()).toBe("full"));

		const viewer = screen.getByTestId("review-expanded-portal");
		const anchor = within(viewer).getByRole("button", {
			name: "Refresh",
		});
		anchor.focus();
		clearFocusSpies();

		fireEvent.keyDown(anchor, { key: "Escape" });
		await waitFor(() => expect(presentationOf()).toBe("split"));
		expect(totalFocusCalls()).toBe(0);
		expect(document.activeElement).toBe(anchor);

		fireEvent.keyDown(anchor, { key: "Escape" });
		await waitFor(() => expect(presentationOf()).toBe("closed"));
		await waitFor(() => expect(totalFocusCalls()).toBe(1));
	});

	it("the Full toggle used to leave Full keeps focus in the viewer", async () => {
		await loadRepository();
		await addShell();
		keyJ();
		await waitFor(() => expect(presentationOf()).toBe("split"));
		fireEvent.click(screen.getByRole("button", { name: "Full" }));
		await waitFor(() => expect(presentationOf()).toBe("full"));
		const toggle = screen.getByRole("button", { name: "Exit full" });
		toggle.focus();
		clearFocusSpies();

		fireEvent.click(toggle);
		await waitFor(() => expect(presentationOf()).toBe("split"));
		expect(totalFocusCalls()).toBe(0);
		expect(document.activeElement).toBe(toggle);
	});

	it("a terminal spawned by ⌘T does not take focus from the symbol input", async () => {
		await loadRepository();
		await addShell();
		const before = terms.size;
		clearFocusSpies();
		const mac = detectPlatform() === "mac";
		fireEvent.keyDown(document.body, {
			key: "t",
			code: "KeyT",
			metaKey: mac,
			ctrlKey: !mac,
		});
		const input = await screen.findByTestId("symbol-search-input");
		await waitFor(() => expect(terms.size).toBeGreaterThan(before));
		await waitFor(() => expect(document.activeElement).toBe(input));
		await new Promise((r) => setTimeout(r, 50));
		expect(document.activeElement).toBe(input);
		expect(totalFocusCalls()).toBe(0);
	});

	describe("rail peek", () => {
		const keyT = () => {
			const mac = detectPlatform() === "mac";
			fireEvent.keyDown(document.body, {
				key: "t",
				code: "KeyT",
				metaKey: mac,
				ctrlKey: !mac,
			});
		};
		const rail = () => document.querySelector(".shell-review-rail");

		afterEach(unpinRail);

		it("⌘T shows the rail without pinning it, and the toggle hides it", async () => {
			const write = pinRail(false);
			await loadRepository();
			await addShell();
			expect(rail()).toBeNull();
			keyT();
			await screen.findByTestId("symbol-search-input");
			expect(rail()).not.toBeNull();
			const pinWrites = () =>
				write.mock.calls.filter(
					([patch]) =>
						patch?.companionViewer && "railPinned" in patch.companionViewer,
				);
			expect(pinWrites()).toHaveLength(0);
			fireEvent.click(screen.getByTestId("viewer-rail-toggle"));
			await waitFor(() => expect(rail()).toBeNull());
			expect(pinWrites()).toHaveLength(0);
		});

		it("⌘T from the terminal's hidden textarea stays New terminal: no viewer, no mode change", async () => {
			await loadRepository();
			await addShell();
			const host = document.createElement("div");
			host.className = "xterm";
			const area = document.createElement("textarea");
			host.appendChild(area);
			document.body.appendChild(host);
			area.focus();
			const mac = detectPlatform() === "mac";
			fireEvent.keyDown(area, {
				key: "t",
				code: "KeyT",
				metaKey: mac,
				ctrlKey: !mac,
			});
			await new Promise((r) => setTimeout(r, 50));
			expect(presentationOf()).toBe("closed");
			expect(screen.queryByTestId("review-expanded-portal")).toBeNull();
			expect(screen.queryByTestId("symbol-search-input")).toBeNull();
			host.remove();
		});

		it("switching to Changes ends the peek", async () => {
			await loadRepository();
			await addShell();
			keyT();
			await screen.findByTestId("symbol-search-input");
			fireEvent.click(screen.getByTestId("viewer-mode-changes"));
			await waitFor(() => expect(rail()).toBeNull());
			fireEvent.click(screen.getByTestId("viewer-mode-files"));
			expect(rail()).toBeNull();
		});

		it("closing and reopening the viewer shows no rail", async () => {
			await loadRepository();
			await addShell();
			keyT();
			await screen.findByTestId("symbol-search-input");
			keyJ();
			await waitFor(() => expect(presentationOf()).toBe("closed"));
			keyJ();
			await waitFor(() => expect(presentationOf()).toBe("split"));
			expect(rail()).toBeNull();
		});
	});

	describe("when the viewer covers the terminal", () => {
		function focusFakeTerminal() {
			const xterm = document.createElement("div");
			xterm.className = "xterm";
			const sink = document.createElement("textarea");
			xterm.appendChild(sink);
			document.body.appendChild(xterm);
			sink.focus();
			return xterm;
		}
		const viewerRoot = () =>
			document.querySelector<HTMLElement>(".shell-companion-viewer");

		it("entering Full moves focus from the terminal to the viewer", async () => {
			await loadRepository();
			await addShell();
			keyJ();
			await waitFor(() => expect(presentationOf()).toBe("split"));
			const xterm = focusFakeTerminal();
			try {
				fireEvent.click(screen.getByRole("button", { name: "Full" }));
				await waitFor(() => expect(presentationOf()).toBe("full"));
				await waitFor(() => expect(document.activeElement).toBe(viewerRoot()));
			} finally {
				xterm.remove();
			}
		});

		it("the focus shortcut brings focus into a Full viewer", async () => {
			await loadRepository();
			await addShell();
			keyJ();
			await waitFor(() => expect(presentationOf()).toBe("split"));
			fireEvent.click(screen.getByRole("button", { name: "Full" }));
			await waitFor(() => expect(presentationOf()).toBe("full"));
			(document.activeElement as HTMLElement | null)?.blur();
			const mac = detectPlatform() === "mac";
			fireEvent.keyDown(document.body, {
				key: "'",
				code: "Quote",
				metaKey: mac,
				ctrlKey: !mac,
			});
			expect(document.activeElement).toBe(viewerRoot());
		});

		it("entering Full leaves focus alone when it is not in a terminal", async () => {
			await loadRepository();
			await addShell();
			keyJ();
			await waitFor(() => expect(presentationOf()).toBe("split"));
			const toggle = screen.getByRole("button", { name: "Full" });
			toggle.focus();
			fireEvent.click(toggle);
			await waitFor(() => expect(presentationOf()).toBe("full"));
			expect(viewerRoot()).not.toBe(document.activeElement);
		});
	});

	// Raising the main window focuses the note again before the jump comes, and
	// from then on the sheet's focus trap holds it.
	it("a jump to a terminal takes the focus out of an open session note", async () => {
		pinRail(false);
		let jump: (target: AutoRunJump) => void = () => {};
		Object.assign(window.phingoo!, {
			autoRuns: {
				onState: () => () => {},
				getState: () => new Promise(() => {}),
				onJump: (listener: typeof jump) => {
					jump = listener;
					return () => {};
				},
			},
		});
		const xterm = document.body.appendChild(document.createElement("textarea"));
		try {
			await loadRepository();
			await addShell();
			const [[terminalSessionId, term]] = terms;
			term.focus.mockImplementation(() => xterm.focus());
			fireEvent.click(screen.getByRole("button", { name: "Open note" }));
			const note = await screen.findByRole("textbox", { name: "Session note" });
			fireEvent.change(note, { target: { value: "typed" } });
			note.blur();
			note.focus();

			jump({ kind: "terminal", workspaceId: "r1", terminalSessionId });

			await waitFor(() => expect(document.activeElement).toBe(xterm));
			expect(
				screen.queryByRole("textbox", { name: "Session note" }),
			).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "Open note" }));
			expect(
				await screen.findByRole("textbox", { name: "Session note" }),
			).toHaveValue("typed");
		} finally {
			xterm.remove();
			unpinRail();
		}
	});

	it("opening the split does not move focus to the terminal", async () => {
		await loadRepository();
		await addShell();
		await addShell();
		const input = document.createElement("input");
		document.body.appendChild(input);
		input.focus();
		clearFocusSpies();
		keyJ();
		await waitFor(() => expect(presentationOf()).toBe("split"));
		expect(totalFocusCalls()).toBe(0);
		input.remove();
	});

	it("selecting a tab in split still focuses its terminal", async () => {
		await loadRepository();
		await addShell();
		await addShell();
		keyJ();
		await waitFor(() => expect(presentationOf()).toBe("split"));
		const tabs = await screen.findAllByTestId("companion-tab");
		expect(tabs.length).toBeGreaterThanOrEqual(2);
		const inactive = tabs.find(
			(t) => t.getAttribute("aria-selected") !== "true",
		)!;
		clearFocusSpies();

		fireEvent.click(inactive);
		await waitFor(() => expect(totalFocusCalls()).toBeGreaterThan(0));
		const focused = [...terms.values()].filter(
			(t) => t.focus.mock.calls.length > 0,
		);
		expect(focused).toHaveLength(1);
		expect(focused[0].focus).toHaveBeenCalledTimes(1);
	});
});
