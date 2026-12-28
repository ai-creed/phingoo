import {
	describe,
	it,
	expect,
	vi,
	beforeEach,
	afterEach,
	onTestFinished,
} from "vitest";
import { pinRail, unpinRail } from "../helpers/pin-rail";
import {
	act,
	render,
	screen,
	fireEvent,
	waitFor,
	within,
} from "@testing-library/react";
import type { AutoRunJump } from "../../../shared/contracts/auto-runs";
import type {
	AgentCliProbes,
	PluginSnapshot,
	WhisperWorktreeState,
} from "../../../shared/models/ecosystem-plugin";
import type { GitSummary } from "../../../shared/models/git-summary";
import type { TerminalLinkTarget } from "../../../src/features/terminals/logic/terminal-link-provider";
import {
	autoRunsApi,
	fromTerminal,
	startAutoRunsMain,
} from "../helpers/auto-runs-main";
import { backend } from "../helpers/fake-desktop";
// Before open-diff, which would load the real Monaco.
import { monaco } from "../helpers/open-editor";
import { startComment } from "../helpers/open-diff";
import { worktree } from "../helpers/saved-workspace";
import { makeRun } from "../plugins/helpers/make-auto-run-json";

let terminalIdCounter = 0;

const { terms, links, makeFakeTerm } = vi.hoisted(() => {
	type FakeTerm = { focus: ReturnType<typeof vi.fn> } & Record<string, unknown>;
	const terms = new Map<string, FakeTerm>();
	/** What a press on a link in a terminal calls. */
	const links = new Map<string, (target: TerminalLinkTarget) => void>();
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
	return { terms, links, makeFakeTerm };
});

// The real registry builds xterm instances; swap only attach so the real
// TerminalPane and TerminalPanel run against a spy-able terminal.
vi.mock("../../../src/features/terminals/logic/terminal-registry", async () => {
	const actual = await vi.importActual<
		typeof import("../../../src/features/terminals/logic/terminal-registry")
	>("../../../src/features/terminals/logic/terminal-registry");
	const overrides: Record<string, unknown> = {
		attach: (
			sessionId: string,
			container: HTMLElement,
			options?: { links: { onOpen: (target: TerminalLinkTarget) => void } },
		) => {
			if (options) links.set(sessionId, options.links.onOpen);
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
		previewCreateWorktree: vi.fn().mockRejectedValue(new Error("no preview")),
		refreshRemote: vi.fn().mockResolvedValue({ ok: true }),
		listRemoteBranches: vi
			.fn()
			.mockResolvedValue({ branches: [], defaultBranch: "HEAD" }),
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
		openForEdit: vi.fn(),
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
import { watchJumps } from "../../../src/lib/last-jump";
import { writeTourVersionSeen } from "../../../src/features/onboarding/logic/onboarding-storage";
import { CURRENT_TOUR_VERSION } from "../../../src/features/onboarding/logic/tour-steps";
import { RunsView } from "../../../src/features/auto-runs/components/RunsView";
import { useAutoRunsState } from "../../../src/features/auto-runs/hooks/use-auto-runs-state";
import { ToastProvider } from "../../../src/features/ui/toast/ToastProvider";
import { registerInlineEditor } from "../../../src/features/viewer/inline-editor-registry";
import {
	files,
	git,
	plugins,
	repository,
	reviewComments,
	terminals,
	workspace,
} from "../../../src/lib/desktop-client";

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

const NO_CHANGES: GitSummary = {
	branchName: "main",
	isDirty: false,
	changedFileCount: 0,
	changedFiles: [],
	recentCommits: [],
};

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

	describe("a jump from the window of insights", () => {
		const REFUSED =
			"Could not go to the session. A dialog or a menu is open in the main window.";
		let jump: (target: AutoRunJump) => void;
		let xterm: HTMLElement;

		beforeEach(() => {
			writeTourVersionSeen(CURRENT_TOUR_VERSION);
			pinRail(false);
			Object.assign(window.phingoo!, {
				autoRuns: {
					onState: () => () => {},
					getState: () => new Promise(() => {}),
					onJump: (listener: typeof jump) => {
						jump = listener;
						return autoRunsApi.onJump(listener);
					},
				},
			});
			xterm = document.body.appendChild(document.createElement("textarea"));
		});
		afterEach(() => {
			xterm.remove();
			unpinRail();
			localStorage.clear();
		});

		const shortcut = (key: string, shiftKey = false) => {
			const mac = detectPlatform() === "mac";
			fireEvent.keyDown(document.body, {
				key,
				code: `Key${key.toUpperCase()}`,
				shiftKey,
				metaKey: mac,
				ctrlKey: !mac,
			});
		};
		/** The last terminal that was started, which takes the focus for real. */
		const lastTerminal = () => {
			const [terminalSessionId, term] = [...terms].at(-1)!;
			term.focus.mockImplementation(() => xterm.focus());
			return terminalSessionId;
		};
		const focused = () => document.activeElement as HTMLElement;
		/** As the main window does when it is raised, before the jump comes. */
		const raise = () => {
			const element = focused();
			element.blur();
			element.focus();
		};

		it.each<[string, (terminalSessionId: string) => AutoRunJump]>([
			[
				"a terminal",
				(terminalSessionId) => ({
					kind: "terminal",
					workspaceId: "r1",
					terminalSessionId,
				}),
			],
			["the main session", () => ({ kind: "workspace", workspaceId: "r1" })],
		])("closes an open session note on its way to %s", async (_, target) => {
			await loadRepository();
			await addShell();
			const terminal = lastTerminal();
			const open = () =>
				fireEvent.click(screen.getByRole("button", { name: "Open note" }));
			const note = { name: "Session note" };
			open();
			fireEvent.change(await screen.findByRole("textbox", note), {
				target: { value: "typed" },
			});
			raise();

			jump(target(terminal));

			await waitFor(() =>
				expect(screen.queryByRole("textbox", note)).toBeNull(),
			);
			if (target(terminal).kind === "terminal") {
				expect(document.activeElement).toBe(xterm);
			}
			open();
			expect(await screen.findByRole("textbox", note)).toHaveValue("typed");
		});

		const shown = () =>
			document
				.querySelector('.shell-terminal-host[data-active="true"]')
				?.getAttribute("data-workspace-id");
		const row = (repository = "test-repo") =>
			within(screen.getByRole("group", { name: repository })).getByRole(
				"button",
				{ name: /^main/ },
			);
		const paneOf = (terminalSessionId: string) =>
			document.querySelector<HTMLElement>(
				`[data-terminal-session-id="${terminalSessionId}"]`,
			);
		const closeShell = async () => {
			const buttons = () =>
				document.querySelectorAll<HTMLElement>(
					'.shell-terminal-host[data-active="true"] [aria-label="Close shell"]',
				);
			const { length } = buttons();
			fireEvent.click(buttons()[0]);
			const question = screen.queryByTestId("confirm-dialog");
			if (question) {
				fireEvent.click(within(question).getAllByRole("button").at(-1)!);
			}
			await waitFor(() => expect(buttons()).toHaveLength(length - 1));
		};
		/** Beside r1, and shows it. */
		const loadOther = async () => {
			const main = (repositoryId: string, path: string) => ({
				id: path,
				repositoryId,
				branchName: "main",
				path,
				label: "main",
				isMain: true,
			});
			vi.mocked(repository.listWorktrees).mockImplementation(async (id) => [
				id === "r1" ? main("r1", "/repo") : main("r2", "/other"),
			]);
			vi.mocked(workspace.openRepository).mockResolvedValueOnce({
				workspaceId: "r2",
				repository: { id: "r2", name: "other", rootPath: "/other", repoId: "" },
			});
			shortcut("o");
			fireEvent.change(await screen.findByLabelText("Repository path"), {
				target: { value: "/other" },
			});
			fireEvent.click(screen.getByRole("button", { name: "Load" }));
			await waitFor(() => expect(shown()).toBe("r2"));
			await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		};
		/** r1 is on the screen, and the target is a terminal of r2. */
		const twoWorkspaces = async () => {
			await loadRepository();
			await loadOther();
			await addShell();
			const target = {
				kind: "terminal",
				workspaceId: "r2",
				terminalSessionId: lastTerminal(),
			} as const;
			fireEvent.click(row());
			await waitFor(() => expect(shown()).toBe("r1"));
			return target;
		};
		const expectRefusalUnder = async (held: Element, target: AutoRunJump) => {
			raise();

			jump(target);

			expect(await screen.findByText(REFUSED)).toBeInTheDocument();
			expect(shown()).toBe("r1");
			expect(focused()).toBe(held);
		};
		const expectArrival = async (target: AutoRunJump) => {
			jump(target);

			await waitFor(() => expect(shown()).toBe("r2"));
			await waitFor(() => expect(document.activeElement).toBe(xterm));
		};

		it("leaves New worktree, and the workspace it is for, on the screen", async () => {
			const target = await twoWorkspaces();
			shortcut("n");
			const name = await screen.findByLabelText("Name");
			fireEvent.change(name, { target: { value: "typed" } });

			await expectRefusalUnder(name, target);
			expect(name).toHaveValue("typed");

			fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
			await expectArrival(target);
		});

		describe("a title that is being typed", () => {
			const field = () =>
				screen.queryByRole("textbox", { name: "Rename session" });
			const titled = () =>
				within(screen.getByRole("group", { name: "test-repo" })).queryByRole(
					"button",
					{ name: /^typed main/ },
				);
			const typeTitle = async () => {
				const target = await twoWorkspaces();
				fireEvent.keyDown(row(), { key: "F2" });
				fireEvent.change(field()!, { target: { value: "typed" } });
				return target;
			};

			it("is saved when a jump to a terminal of another workspace ends it", async () => {
				await expectArrival(await typeTitle());

				expect(field()).toBeNull();
				expect(titled()).toBeInTheDocument();
			});

			it.each([
				["Enter", "saved"],
				["Escape", "dropped"],
			])(
				"is still there after a jump that leaves its field open, and with %s it is %s",
				async (key) => {
					await typeTitle();
					// Without a terminal that takes the focus.
					xterm.remove();
					jump({ kind: "workspace", workspaceId: "r2" });
					await waitFor(() => expect(shown()).toBe("r2"));
					expect(field()).toHaveValue("typed");

					fireEvent.keyDown(field()!, { key });

					expect(field()).toBeNull();
					expect(!!titled()).toBe(key === "Enter");
				},
			);
		});

		it("does not begin a rename that did not get to its workspace", async () => {
			await twoWorkspaces();
			const requestSwitch = vi.fn(async () => "cancel" as const);
			const unregister = registerInlineEditor(
				{ workspaceId: "r1", worktreeId: "/repo", relativePath: "a.ts" },
				{ requestSwitch, isDirty: () => true },
			);
			fireEvent.keyDown(row("other"), { key: "F2" });
			await waitFor(() => expect(requestSwitch).toHaveBeenCalled());
			unregister();
			expect(shown()).toBe("r1");

			await expectArrival({ kind: "workspace", workspaceId: "r2" });
		});

		it.each([
			[
				"the Presets menu",
				() => {
					const presets = screen.getByRole("button", { name: /Presets/ });
					presets.focus();
					fireEvent.keyDown(presets, { key: "Enter" });
				},
			],
			["the menu of a row", () => fireEvent.contextMenu(row())],
		])("leaves %s open, and the session it is for", async (_, open) => {
			const target = await twoWorkspaces();
			open();
			const menu = await screen.findByRole("menu");
			await waitFor(() => expect(menu).toContainElement(focused()));

			await expectRefusalUnder(focused(), target);
			expect(menu).toBeInTheDocument();

			fireEvent.keyDown(focused(), { key: "Escape" });
			await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
			await expectArrival(target);
		});

		it.each([
			[
				"the Presets menu",
				() => {
					const presets = screen.getByRole("button", { name: /Presets/ });
					presets.focus();
					fireEvent.keyDown(presets, { key: "Enter" });
				},
			],
			[
				"the menu of a row",
				() => {
					row().focus();
					fireEvent.contextMenu(row());
				},
			],
		])("keeps the focus if %s was closed just before", async (_, open) => {
			await loadRepository();
			await addShell();
			const terminalSessionId = lastTerminal();
			(terms.get(terminalSessionId)!.element as HTMLElement).append(xterm);
			open();
			const menu = await screen.findByRole("menu");
			await waitFor(() => expect(menu).toContainElement(focused()));

			fireEvent.keyDown(focused(), { key: "Escape" });
			jump({ kind: "terminal", workspaceId: "r1", terminalSessionId });
			await waitFor(() => expect(focused()).toBe(xterm));
			await new Promise((done) => setTimeout(done, 20));

			expect(focused()).toBe(xterm);
		});

		describe("what was begun before it and comes late", () => {
			/** Each terminal takes the focus for real, inside its pane. */
			const focusable = (terminalSessionId: string) => {
				const { element, focus } = terms.get(terminalSessionId)!;
				const area = document.createElement("textarea");
				(element as HTMLElement).replaceChildren(area);
				focus.mockImplementation(() => area.focus());
				return area;
			};
			const created = () => [...terms.keys()].at(-1)!;
			const started = async (order: () => void) => {
				const before = created();
				order();
				await waitFor(() => expect(created()).not.toBe(before));
				return created();
			};
			const settled = () => new Promise((done) => setTimeout(done, 20));
			let width: number;
			const observers = new Set<() => void>();
			/** Of the work area, also of one that is on the screen already. */
			const setWidth = (next: number) => {
				width = next;
				act(() => observers.forEach((tell) => tell()));
				vi.stubGlobal(
					"ResizeObserver",
					class {
						constructor(
							private report: (
								entries: { contentRect: { width: number } }[],
							) => void,
						) {}
						tell = () => this.report([{ contentRect: { width } }]);
						observe = () => {
							observers.add(this.tell);
							this.tell();
						};
						unobserve = () => {};
						disconnect = () => void observers.delete(this.tell);
					},
				);
			};
			afterEach(() => {
				vi.unstubAllGlobals();
				observers.clear();
			});
			/** Its read of the changes ends only when the result is called. */
			const pressLink = (terminalSessionId: string) => {
				let answer = (_summary: GitSummary) => {};
				vi.mocked(git.readSummary).mockReturnValueOnce(
					new Promise((resolve) => (answer = resolve)),
				);
				links.get(terminalSessionId)!({
					relativePath: "b.ts",
					line: 20,
					column: null,
				});
				return () => answer(NO_CHANGES);
			};
			/** The same, but it waits for the question about unsaved edits. */
			const pressLinkThatAsks = async (terminalSessionId: string) => {
				let answer = (_answer: "proceed") => {};
				const requestSwitch = vi
					.fn(async () => "proceed" as const)
					.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
				onTestFinished(
					registerInlineEditor(
						{ workspaceId: "r1", worktreeId: "wt1", relativePath: "a.ts" },
						{ requestSwitch, isDirty: () => true },
					),
				);
				pressLink(terminalSessionId)();
				await waitFor(() => expect(requestSwitch).toHaveBeenCalled());
				return () => answer("proceed");
			};
			/** The next terminal is focusable as soon as it is attached. */
			const nextFocusable = () => {
				const set = vi.spyOn(terms, "set").mockImplementation((id, term) => {
					set.mockRestore();
					terms.set(id, term);
					focusable(id);
					return terms;
				});
			};

			/** The next shell starts only when the result is called. */
			const holdNextShell = () => {
				const { create } = vi.mocked(terminals);
				const answer = create.getMockImplementation()!;
				let start = () => {};
				create.mockImplementationOnce(
					(...args) =>
						new Promise((resolve) => {
							start = () => resolve(answer(...args));
						}),
				);
				return () => start();
			};

			/** Without agents to choose from, a session begins with a shell. */
			const loadWithFirstShell = async () => {
				vi.mocked(plugins.agentClis).mockResolvedValue({
					claude: { kind: "not-found" },
					codex: { kind: "not-found" },
				} as AgentCliProbes);
				const before = terms.size;
				await loadRepository();
				await waitFor(() => expect(terms.size).toBeGreaterThan(before));
			};

			/** The second agent that is launched waits until the first is ready. */
			const loadWithCollab = async () => {
				vi.mocked(plugins.list).mockResolvedValue([
					{
						id: "whisper",
						enabled: true,
						installPath: null,
						status: { state: "on-healthy" },
					} as PluginSnapshot,
				]);
				vi.mocked(plugins.agentClis).mockResolvedValue({
					claude: { kind: "found", path: "", version: null },
					codex: { kind: "found", path: "", version: null },
				} as AgentCliProbes);
				let push = (_states: WhisperWorktreeState[]) => {};
				vi.mocked(plugins.onWhisperStateChanged).mockImplementation((tell) => {
					push = tell;
					return () => {};
				});
				await loadRepository();
				const launch = async (provider: string) =>
					fireEvent.click(
						await screen.findByTestId(`agent-launch-${provider}`),
					);
				const collabIsReady = () =>
					push([
						{
							worktreeId: "wt1",
							collabId: "c",
							daemonAlive: true,
							liveFeed: "socket",
							bindings: [{ agentType: "claude", bindingState: "bound" }],
							workflow: null,
							escalation: null,
							handoffs: [],
						},
					]);
				return { launch, collabIsReady };
			};

			describe.each([
				["the changes", pressLink],
				["the question about edits", pressLinkThatAsks],
			])("a terminal link that waits for %s", (_, press) => {
				it.each([
					["narrow", 700, 700, "at a jump", "closed"],
					["narrow", 700, 700, "without a jump", "forced-full"],
					["narrow", 700, 700, "after leaving a jump", "forced-full"],
					["wide", 1400, 1400, "at a jump", "split"],
					["narrowed", 1400, 700, "at a jump", "closed"],
					["narrowed", 1400, 700, "without a jump", "forced-full"],
					["narrowed", 1400, 700, "after leaving a jump", "forced-full"],
					["widened", 700, 1400, "at a jump", "split"],
					["widened", 700, 1400, "without a jump", "split"],
				])(
					"on a %s window (%d, then %d) %s: %s",
					async (_, atPress, atAnswer, jumped, presentation) => {
						setWidth(atPress);
						await loadRepository();
						const terminalSessionId = await started(() => void addShell());
						const area = focusable(terminalSessionId);
						area.focus();
						const answer = await press(terminalSessionId);
						if (jumped !== "without a jump") {
							jump({ kind: "terminal", workspaceId: "r1", terminalSessionId });
						}
						await settled();
						if (jumped === "after leaving a jump") area.blur();

						setWidth(atAnswer);
						answer();
						await settled();

						expect(presentationOf()).toBe(presentation);
						if (jumped === "at a jump") expect(focused()).toBe(area);
					},
				);
			});

			it.each([
				["a jump to its floating shell leaves it the focus", "jump"],
				["its row takes the focus from its floating shell", "row"],
				["its row leaves the focus to a jump made since", "row, then jump"],
			])("the first shell of a session opened by %s", async (_, opened) => {
				await loadWithFirstShell();
				const floating = await started(() => shortcut("t", true));
				const area = focusable(floating);
				await closeShell();
				const toFloating = {
					kind: "terminal",
					workspaceId: "r1",
					terminalSessionId: floating,
				} as const;
				jump(toFloating);
				await waitFor(() => expect(focused()).toBe(area));
				await started(() => void loadOther());
				const arrive = holdNextShell();
				if (opened === "jump") jump(toFloating);
				else fireEvent.click(row());
				await waitFor(() => expect(shown()).toBe("r1"));
				if (opened === "row, then jump") jump(toFloating);
				await settled();

				nextFocusable();
				const first = await started(arrive);
				await settled();

				expect(paneOf(first)).toBeInTheDocument();
				expect(paneOf(opened === "row" ? first : floating)).toContainElement(
					focused(),
				);
			});

			it.each([
				["leaves the focus where a jump took it", "since"],
				["takes the focus without a jump", "never"],
				["takes the focus if the jump was before its order", "before"],
				["takes the focus if the operator has left the jump", "left"],
			])("an agent that waited for the collab %s", async (_, jumped) => {
				const { launch, collabIsReady } = await loadWithCollab();
				const terminalSessionId = await started(() => void addShell());
				const area = focusable(terminalSessionId);
				const arrive = async () => {
					jump({ kind: "terminal", workspaceId: "r1", terminalSessionId });
					await waitFor(() => expect(focused()).toBe(area));
				};
				const first = await started(() => void launch("claude"));
				if (jumped === "before") await arrive();
				await launch("codex");
				await screen.findByTestId("agent-queued-codex");
				if (jumped === "since" || jumped === "left") await arrive();
				if (jumped === "left") focusable(first).focus();

				nextFocusable();
				const late = await started(collabIsReady);
				await settled();

				expect(paneOf(late)).toBeInTheDocument();
				expect(
					paneOf(jumped === "since" ? terminalSessionId : late),
				).toContainElement(focused());
			});

			/** The docked pane that is selected; a view shows no other one. */
			const selected = () =>
				document
					.querySelector(
						'.shell-terminal-host[data-active="true"] .shell-terminal-slot:not([hidden]):not([data-focus="none"]) [data-terminal-session-id]',
					)
					?.getAttribute("data-terminal-session-id");

			describe("between its arrival and its focus", () => {
				/** `run` comes before the page is drawn, which is a task of its own. */
				const jumpAnd = async (terminalSessionId: string, run: () => void) => {
					jump({ kind: "terminal", workspaceId: "r1", terminalSessionId });
					const hasArrived = watchJumps();
					for (let i = 0; i < 1000 && !hasArrived(); i++) {
						await Promise.resolve();
					}
					expect(hasArrived()).toBe(true);
					expect(paneOf(terminalSessionId)).not.toContainElement(focused());
					run();
				};

				it("an agent that waited for the collab does not take its place", async () => {
					const { launch, collabIsReady } = await loadWithCollab();
					const supervisor = await started(() => void addShell());
					focusable(supervisor);
					await started(() => void launch("claude"));
					keyJ();
					await waitFor(() => expect(presentationOf()).toBe("split"));
					await launch("codex");
					await screen.findByTestId("agent-queued-codex");
					const start = holdNextShell();
					const { length } = vi.mocked(terminals.create).mock.calls;
					collabIsReady();
					await waitFor(() =>
						expect(terminals.create).toHaveBeenCalledTimes(length + 1),
					);
					expect(selected()).not.toBe(supervisor);

					nextFocusable();
					const late = await started(() => void jumpAnd(supervisor, start));
					await settled();

					expect(paneOf(late)).toBeInTheDocument();
					expect(selected()).toBe(supervisor);
					expect(paneOf(supervisor)).toContainElement(focused());
				});

				it.each([
					["does not cover it on a narrow window", 700, 700, "closed"],
					["does not cover it on one that was narrowed", 1400, 700, "closed"],
					["opens beside it on one that was widened", 700, 1400, "split"],
				])("a terminal link %s", async (_, atPress, atAnswer, presentation) => {
					setWidth(atPress);
					await loadRepository();
					const terminalSessionId = await started(() => void addShell());
					const area = focusable(terminalSessionId);
					const answer = pressLink(terminalSessionId);
					setWidth(atAnswer);

					await jumpAnd(terminalSessionId, answer);
					await settled();

					expect(presentationOf()).toBe(presentation);
					expect(focused()).toBe(area);
				});
			});

			describe("under a floating supervisor, with text in a view opened since", () => {
				function Board({ runId }: { runId: string }) {
					return (
						<ToastProvider>
							<RunsView
								host="window"
								state={useAutoRunsState()}
								initialRunId={runId}
							/>
						</ToastProvider>
					);
				}
				/** By the button of the board in its own window. */
				const goTo = async (terminalSessionId: string) => {
					backend.reset();
					backend.folders = { "/repo": "r1" };
					backend.worktrees = { r1: [worktree("/repo", true)] };
					backend.running.set(terminalSessionId, {
						id: terminalSessionId,
						workspaceId: "r1",
						worktreeId: "/repo",
					});
					const run = makeRun({
						supervisor: fromTerminal(terminalSessionId),
						startedBy: null,
					});
					startAutoRunsMain([run], { detached: true });
					Object.assign(window.phingoo!, { autoRuns: autoRunsApi });
					const board = render(<Board runId={run.id} />);
					fireEvent.click(
						await within(board.container).findByRole("button", {
							name: /^go to /,
						}),
					);
					await waitFor(() =>
						expect(paneOf(terminalSessionId)).toContainElement(focused()),
					);
					board.unmount();
				};
				const floatingShell = async () => {
					const floating = await started(() => shortcut("t", true));
					focusable(floating);
					return floating;
				};
				/** Each has gone to the floating shell when its pane is still to come. */
				const orders = {
					"a queued agent": async () => {
						const { launch, collabIsReady } = await loadWithCollab();
						const docked = await started(() => void launch("claude"));
						const floating = await floatingShell();
						await launch("codex");
						await screen.findByTestId("agent-queued-codex");
						await goTo(floating);
						return { floating, docked, arrive: collabIsReady };
					},
					"a first shell": async () => {
						await loadWithFirstShell();
						const floating = await floatingShell();
						await closeShell();
						await started(() => void loadOther());
						const arrive = holdNextShell();
						await goTo(floating);
						return { floating, docked: null, arrive };
					},
				};
				const openFile = async () => {
					shortcut("p", detectPlatform() !== "mac");
					fireEvent.change(await screen.findByTestId("files-overlay-search"), {
						target: { value: "a.ts" },
					});
					const overlay = screen.getByTestId("files-overlay");
					await within(overlay).findByText("a.ts");
					fireEvent.keyDown(focused(), { key: "Enter" });
					await screen.findByTestId("monaco");
				};
				const typeIn = (field: () => HTMLElement) => {
					field().focus();
					fireEvent.change(field(), { target: { value: "typed" } });
					return field;
				};
				/** A new one for each test: the text of an edit outlives its view. */
				const comment = () => ({
					id: crypto.randomUUID(),
					worktreeId: "wt1",
					filePath: "a.ts",
					startLine: 1,
					endLine: 1,
					snippet: "x",
					body: "old",
					source: "working-tree" as const,
					commitSha: null,
					status: "open" as const,
					createdAt: "2026-12-09T17:07:05.000Z",
					addressedAt: null,
				});
				const openChanges = async () => {
					fireEvent.click(screen.getByTestId("review-chipbar-files"));
					fireEvent.click(await screen.findByTestId("viewer-mode-changes"));
					await screen.findByTestId("viewer-step-counter");
					fireEvent.click(screen.getByTestId("viewer-subject"));
					fireEvent.click(await screen.findByRole("option", { name: /a\.ts/ }));
					await screen.findByTestId("diff-editor");
					await screen.findByRole("button", { name: "Edit comment" });
				};
				const commentField = () =>
					document.querySelector<HTMLTextAreaElement>(
						".shell-inline-thread__textarea",
					)!;
				beforeEach(() => {
					vi.mocked(files.listWorktree).mockResolvedValue([
						{ path: "a.ts", type: "file" } as never,
					]);
					vi.mocked(files.openForEdit).mockResolvedValue({
						ok: true,
						content: "saved",
						mtimeMs: 1,
					});
					vi.mocked(git.readSummary).mockResolvedValue({
						...NO_CHANGES,
						isDirty: true,
						changedFileCount: 1,
						changedFiles: [{ path: "a.ts", status: "M" }],
					});
					vi.mocked(git.readDiff).mockResolvedValue({
						path: "a.ts",
						content: "",
						originalContent: "a",
						modifiedContent: "b",
					});
					vi.mocked(reviewComments.list).mockResolvedValue({
						comments: [comment()],
					});
				});
				afterEach(() => {
					vi.mocked(git.readSummary).mockResolvedValue(NO_CHANGES);
					vi.mocked(reviewComments.list).mockResolvedValue({ comments: [] });
				});

				const QUESTION = "Unsaved changes";
				/** Each opens the view and types into it. */
				const typed = {
					"a file": async () => {
						await openFile();
						return typeIn(monaco);
					},
					"a file that was kept with Cancel": async () => {
						await openFile();
						const field = typeIn(monaco);
						keyJ();
						const question = await screen.findByRole("dialog", {
							name: QUESTION,
						});
						fireEvent.click(
							within(question).getByRole("button", { name: "Cancel" }),
						);
						return field;
					},
					"the edit of a comment": async () => {
						await openChanges();
						fireEvent.click(
							screen.getByRole("button", { name: "Edit comment" }),
						);
						return typeIn(commentField);
					},
					"the draft of a comment": async () => {
						await openChanges();
						act(() => startComment());
						return typeIn(commentField);
					},
				};

				/** The first click beside a floating shell minimizes it. */
				const leaveFloatingShell = () => fireEvent.pointerDown(document.body);
				const backIn = async (floating: string) => {
					const [pill] = within(
						screen.getByTestId("floating-shell-pills"),
					).getAllByRole("button");
					pill.focus();
					fireEvent.click(pill);
					await waitFor(() =>
						expect(paneOf(floating)).toContainElement(focused()),
					);
				};
				const expectStillIn = (floating: string) => {
					expect(screen.queryByRole("dialog", { name: QUESTION })).toBeNull();
					expect(paneOf(floating)).toContainElement(focused());
				};

				it.each(
					Object.keys(orders).flatMap((order) =>
						Object.keys(typed).map((text) => [order, text]),
					) as [keyof typeof orders, keyof typeof typed][],
				)("%s leaves %s as it is", async (order, text) => {
					setWidth(700);
					const { floating, docked, arrive } = await orders[order]();
					leaveFloatingShell();
					const field = await typed[text]();
					await backIn(floating);
					expect(presentationOf()).toBe("forced-full");

					nextFocusable();
					const late = await started(arrive);
					await settled();

					expect(presentationOf()).toBe("forced-full");
					expect(field()).toHaveValue("typed");
					expectStillIn(floating);
					expect(terms.get(late)!.focus).not.toHaveBeenCalled();
					expect(selected()).toBe(docked ?? late);
				});

				it("a queued agent leaves a pane selected that was added since", async () => {
					const { floating, arrive } = await orders["a queued agent"]();
					leaveFloatingShell();
					const added = await started(() => void addShell());
					await backIn(floating);
					expect(selected()).toBe(added);

					nextFocusable();
					await started(arrive);
					await settled();

					expect(selected()).toBe(added);
					expectStillIn(floating);
				});
			});
		});

		it("arrives with a floating shell open", async () => {
			await loadRepository();
			await addShell();
			const terminalSessionId = lastTerminal();
			shortcut("t", true);
			await screen.findByTestId("floating-shell-popover");

			jump({ kind: "terminal", workspaceId: "r1", terminalSessionId });

			await waitFor(() => expect(document.activeElement).toBe(xterm));
			expect(screen.queryByTestId("floating-shell-popover")).toBeNull();
			expect(screen.queryByText(REFUSED)).toBeNull();
		});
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
