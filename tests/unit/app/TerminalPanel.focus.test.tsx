import { act, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PERSISTED_SETTINGS } from "../../../shared/models/persisted-settings";
import { TerminalPanel } from "../../../src/app/components/TerminalPanel";
import { FloatingShellPopover } from "../../../src/features/terminals/components/FloatingShellPopover";

vi.mock("../../../src/lib/desktop-client", () => ({
	terminals: {
		resize: async () => {},
		notifyBlur: async () => {},
	},
	diagnostics: { logShellEvent: async () => {} },
}));

vi.mock("../../../src/app/hooks/use-settings", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useSettings: () => ({ settings: DEFAULT_PERSISTED_SETTINGS }),
}));

const { noWatch } = vi.hoisted(() => ({
	noWatch: { chip: null, pleat: null },
}));
vi.mock("../../../src/features/terminals/logic/terminal-registry", () => ({
	terminalRegistry: {
		getWatch: () => noWatch,
		subscribeWatch: () => () => {},
		attach: (sessionId: string, container: HTMLElement) => {
			const element = document.createElement("div");
			element.className = "xterm";
			const input = document.createElement("textarea");
			element.appendChild(input);
			container.appendChild(element);
			return {
				sessionId,
				term: {
					cols: 80,
					rows: 24,
					element,
					buffer: { active: { viewportY: 0, baseY: 0, cursorY: 0 } },
					options: {},
					onTitleChange: () => ({ dispose() {} }),
					attachCustomKeyEventHandler() {},
					scrollLines() {},
					focus: () => input.focus(),
				},
				fitAddon: { fit() {}, proposeDimensions: () => undefined },
				lastTitle: null,
				whenMeasured: () => () => {},
			};
		},
		detach() {},
		isCurrent: () => true,
	},
}));

type PanelProps = ComponentProps<typeof TerminalPanel>;
type PopoverProps = ComponentProps<typeof FloatingShellPopover>;

const none = () => {};
const processOf = (id: string) =>
	({
		id,
		worktreeId: "wt",
		terminalSessionId: `t-${id}`,
		label: id,
		status: "running",
	}) as PopoverProps["process"];
const sessionOf = (id: string) =>
	({ id: `t-${id}`, worktreeId: "wt", status: "running" }) as NonNullable<
		PopoverProps["session"]
	>;

type Shown = {
	/** The panes in the slots, and those of them that have a shell. */
	slots: string[];
	started: string[];
	active: string;
	floating?: boolean;
	/** Beside the terminals, with a text field. */
	fileView?: boolean;
	focusSignal?: number;
	focusRequest?: PanelProps["focusRequest"];
	latePaneId?: string;
};

function Session({
	slots,
	started,
	active,
	floating = false,
	fileView = false,
	focusSignal = 0,
	focusRequest,
	latePaneId,
}: Shown) {
	return (
		<>
			{floating && (
				<FloatingShellPopover
					process={processOf("floating")}
					session={sessionOf("floating")}
					theme={{}}
					pinDisabled={false}
					onMinimize={none}
					onPin={none}
					onClose={none}
					onTitleChange={none}
					focusRequest={focusRequest}
				/>
			)}
			<TerminalPanel
				terminalTheme={{}}
				workspaceState={
					{
						selectedWorktreeId: "wt",
						processSessionsById: Object.fromEntries(
							slots.map((id) => [id, processOf(id)]),
						),
					} as unknown as PanelProps["workspaceState"]
				}
				activeWorktree={
					{ id: "wt", path: "/wt" } as PanelProps["activeWorktree"]
				}
				activeSession={
					{
						activeProcessSessionId: active,
						expandedFloatingShellId: floating ? "floating" : null,
					} as PanelProps["activeSession"]
				}
				sessions={started.map(sessionOf)}
				companion={fileView}
				layoutId="2-v"
				slotProcessIds={slots}
				terminalFocusSignal={focusSignal}
				focusRequest={focusRequest}
				latePaneId={latePaneId}
				dispatch={none}
				selectActiveProcess={none}
				onCloseSlot={none}
				onRestartSlot={none}
				onPromoteSlot={none}
				onStartShellInSlot={none}
				agentProviders={[]}
				onLaunchAgentInSlot={none}
				findProcessByTerminalSessionId={() => null}
			/>
			{fileView && <input aria-label="file" />}
		</>
	);
}

const show = async (first: Shown) => {
	const { rerender } = render(<Session {...first} />);
	await act(async () => {});
	return async (next: Shown) => {
		rerender(<Session {...next} />);
		await act(async () => {});
	};
};
const focused = () =>
	document.activeElement
		?.closest("[data-terminal-session-id]")
		?.getAttribute("data-terminal-session-id");
const jumpTo = (id: string) => ({
	focusRequest: { terminalSessionId: `t-${id}` },
});

describe("a pane that gets its shell late", () => {
	const slots = ["supervisor", "late"];

	it("leaves the focus with the terminal in a slot that a jump has gone to", async () => {
		const jumped = { slots, active: "supervisor" };
		const then = await show({
			...jumped,
			started: ["supervisor"],
			...jumpTo("supervisor"),
		});
		expect(focused()).toBe("t-supervisor");

		await then({ ...jumped, started: slots });

		expect(focused()).toBe("t-supervisor");
	});

	it("leaves the focus with a floating shell, also as the active pane behind it", async () => {
		const jumped = { slots: ["late"], active: "late", floating: true };
		const then = await show({
			...jumped,
			started: [],
			...jumpTo("floating"),
		});
		expect(focused()).toBe("t-floating");

		await then({ ...jumped, started: ["late"] });
		expect(focused()).toBe("t-floating");
		await then({ ...jumped, started: ["late"] });
		expect(focused()).toBe("t-floating");

		await then({ ...jumped, started: ["late"], focusSignal: 1 });
		expect(focused()).toBe("t-late");
	});

	describe("behind a floating shell", () => {
		/** The floating shell has the focus, nothing else runs. */
		const behind = async (over: Partial<Shown> = {}) => {
			let shown: Shown = {
				slots: ["other", "late"],
				active: "other",
				started: [],
				floating: true,
				...over,
			};
			const then = await show({ ...shown, ...jumpTo("floating") });
			const goOn = async (next: Partial<Shown>, once?: Partial<Shown>) => {
				shown = { ...shown, ...next };
				await then({ ...shown, ...once });
			};
			await goOn({});
			expect(focused()).toBe("t-floating");
			return {
				goOn,
				/** By a shortcut, which leaves the focus where it is. */
				choose: () => goOn({ active: "late", focusSignal: 1 }),
				comes: () => goOn({ started: ["late"] }),
			};
		};

		it.each(["other", "late"])(
			"takes the focus if the operator has chosen it meanwhile, with %s active before",
			async (active) => {
				const { choose, comes } = await behind({ active });
				await choose();
				expect(focused()).toBe("t-floating");

				await comes();

				expect(focused()).toBe("t-late");
			},
		);

		it("takes the focus if the file view was closed with the focus in it", async () => {
			const { goOn, comes } = await behind({ active: "late" });
			await goOn({ fileView: true });
			screen.getByLabelText("file").focus();
			await goOn({ fileView: false, focusSignal: 1 });
			expect(document.body).toHaveFocus();

			await comes();

			expect(focused()).toBe("t-late");
		});

		it.each<[string, Partial<Shown>, Partial<Shown> | undefined]>([
			["opened", { floating: true }, undefined],
			["gone to by a jump", {}, jumpTo("floating")],
		])(
			"does not if the floating shell was %s after that choice",
			async (_, next, once) => {
				const { goOn, choose, comes } = await behind();
				if (next.floating) await goOn({ floating: false });
				await choose();
				await goOn(next, once);

				await comes();

				expect(focused()).toBe("t-floating");
			},
		);

		it("does not if only the file view was closed, and it is no choice then", async () => {
			const { goOn, comes } = await behind({ active: "late" });
			await goOn({ fileView: true });
			await goOn({ fileView: false, focusSignal: 1 });

			await comes();

			expect(focused()).toBe("t-floating");
		});

		it("does if the floating shell closes in the same moment", async () => {
			const { goOn } = await behind({ active: "late" });

			await goOn({ floating: false, started: ["late"] });

			expect(focused()).toBe("t-late");
		});

		it("does if the file view was closed after the choice", async () => {
			const { goOn, choose, comes } = await behind({ fileView: true });
			await choose();
			await goOn({ fileView: false, focusSignal: 2 });

			await comes();

			expect(focused()).toBe("t-late");
		});
	});

	it("takes the focus as the active pane if no floating shell is open", async () => {
		const then = await show({ slots, active: "late", started: [] });
		expect(focused()).toBeUndefined();

		await then({ slots, active: "late", started: ["late"] });

		expect(focused()).toBe("t-late");
	});
});

it("a new terminal takes the focus from a floating shell", async () => {
	const then = await show({
		slots: ["first"],
		active: "first",
		started: ["first"],
		floating: true,
		...jumpTo("floating"),
	});
	expect(focused()).toBe("t-floating");

	await then({
		slots: ["first", "new"],
		active: "new",
		started: ["first", "new"],
		floating: true,
	});

	expect(focused()).toBe("t-new");
});

it("a first pane that came after a jump leaves the focus with a floating shell until it is chosen", async () => {
	const before = { slots: [], active: "", started: [], floating: true };
	const then = await show({ ...before, ...jumpTo("floating") });
	await then(before);
	const come = {
		...before,
		slots: ["late"],
		active: "late",
		started: ["late"],
		latePaneId: "late",
	};

	await then(come);
	expect(focused()).toBe("t-floating");

	await then({ ...come, focusSignal: 1 });
	expect(focused()).toBe("t-late");
});
