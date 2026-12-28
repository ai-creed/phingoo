// @vitest-environment jsdom
// Must stay ahead of anything that loads xterm.
import {
	installXtermJsdomPolyfills,
	writeAsync,
} from "../../terminals/helpers/xterm-jsdom.js";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "xterm";
import type {
	AutoRunAgentView,
	AutoRunDetail,
	AutoRunPeekEvent,
	AutoRunPeekStatus,
	AutoRunsState,
} from "../../../../shared/contracts/auto-runs.js";
import { AgentPane } from "../../../../src/features/auto-runs/components/AgentPane.js";
import { RunsView } from "../../../../src/features/auto-runs/components/RunsView.js";
import { SessionPeek } from "../../../../src/features/auto-runs/components/SessionPeek.js";
import { usePeekStream } from "../../../../src/features/auto-runs/hooks/use-peek-stream.js";
import { terminalThemeFor } from "../../../../src/features/terminals/logic/terminal-themes.js";
import { makeRow } from "../../plugins/helpers/make-auto-run-json.js";
import { fakeWhisper } from "./fake-whisper.js";

const NOW = Date.parse("2026-12-09T20:00:00.000Z");
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();
const LABEL = "live session · last screen · read-only";

type Call = { name: string; args: unknown[] };

let calls: Call[];
let answers: Record<string, (...args: never[]) => unknown>;
let listeners: Set<(event: AutoRunPeekEvent) => void>;
let terminals: Terminal[];
let disposed: Terminal[];

/** Every call on `window.phingoo`, at any depth, is recorded. */
function recorder(path: string): unknown {
	const known = new Map<string, unknown>();
	return new Proxy(function () {}, {
		get(_target, key) {
			if (typeof key !== "string" || key === "then") return undefined;
			if (!known.has(key)) {
				known.set(key, recorder(path ? `${path}.${key}` : key));
			}
			return known.get(key);
		},
		apply(_target, _self, args: never[]) {
			calls.push({ name: path, args });
			return answers[path]
				? answers[path](...args)
				: Promise.resolve(undefined);
		},
	});
}

beforeEach(() => {
	installXtermJsdomPolyfills();
	calls = [];
	listeners = new Set();
	terminals = [];
	disposed = [];
	answers = {
		"autoRuns.onPeek": (cb: (event: AutoRunPeekEvent) => void) => {
			listeners.add(cb);
			return () => listeners.delete(cb);
		},
		"autoRuns.onRunDetail": () => () => {},
		"autoRuns.onState": () => () => {},
	};
	(window as unknown as { phingoo: unknown }).phingoo = recorder("");
	const open = Terminal.prototype.open;
	vi.spyOn(Terminal.prototype, "open").mockImplementation(function (
		this: Terminal,
		host: HTMLElement,
	) {
		terminals.push(this);
		open.call(this, host);
	});
	const dispose = Terminal.prototype.dispose;
	vi.spyOn(Terminal.prototype, "dispose").mockImplementation(function (
		this: Terminal,
	) {
		disposed.push(this);
		dispose.call(this);
	});
});

const allDisposed = () => vi.waitFor(() => expect(disposed).toEqual(terminals));

afterEach(async () => {
	cleanup();
	// A disposal left pending would run after the DOM is gone.
	await allDisposed();
	vi.restoreAllMocks();
	document.documentElement.removeAttribute("data-theme");
});

const agent = (
	over: Partial<AutoRunAgentView> = {},
	name = "claude",
): AutoRunAgentView => ({
	agent: name,
	role: "implementer",
	alive: true,
	exitedAt: null,
	lastEntryAt: ago(120),
	lastOutputAt: ago(120),
	lastMessages: [],
	screen: { cols: 100, rows: 30 },
	peek: "attached",
	...over,
});

function Harness({
	view,
	now = NOW,
	drawn = true,
}: {
	view: AutoRunAgentView;
	now?: number;
	drawn?: boolean;
}) {
	const stream = usePeekStream("a");
	return drawn ? <SessionPeek stream={stream} agent={view} now={now} /> : null;
}

const encode = (text: string) => new TextEncoder().encode(text);

/** Lets xterm work off its write queue. */
async function flush() {
	await act(async () => {
		const term = terminals.at(-1);
		if (term && !disposed.includes(term)) await writeAsync(term, "");
	});
}

async function push(event: AutoRunPeekEvent) {
	act(() => {
		for (const listener of listeners) listener(event);
	});
	await flush();
}

const bytes = (
	kind: "reset" | "append",
	text: string,
	over: { runId?: string; agent?: string; at?: number } = {},
): AutoRunPeekEvent => ({
	runId: "a",
	agent: "claude",
	at: NOW,
	...over,
	kind,
	bytes: encode(text),
});

const lost: AutoRunPeekEvent = {
	runId: "a",
	agent: "claude",
	kind: "unavailable",
};
const closed: AutoRunPeekEvent = { ...lost, kind: "closed" };

const screenText = (term = terminals.at(-1)!) => {
	const buffer = term.buffer.active;
	const lines: string[] = [];
	for (let i = 0; i < buffer.length; i++) {
		lines.push(buffer.getLine(i)!.translateToString(true));
	}
	return lines.join("\n").trimEnd();
};

const one = (selector: string) => document.querySelector<HTMLElement>(selector);
// By attribute: with a real xterm in the document, a role query takes hundreds
// of milliseconds.
const region = () => one(`[role="region"][aria-label="${LABEL}"]`)!;
const shown = () => one(".rv-peek")!.textContent;
const age = () => one(".rv-peek-age")?.textContent ?? null;
const topRow = () => one(".rv-peek-window")!.dataset.topRow;

async function mount(view = agent()) {
	const rendered = render(<Harness view={view} />);
	await flush();
	return rendered;
}

describe("SessionPeek screen", () => {
	it("emulates the given size and ends at the lowest row with text", async () => {
		await mount();
		await push(bytes("reset", "\x1b[25;1Hat the bottom\x1b[1;1Htop"));

		const [term] = terminals;
		expect([term.cols, term.rows, term.options.scrollback]).toEqual([
			100, 30, 0,
		]);
		expect(topRow()).toBe("15");
		expect(one(".rv-peek-host")!.style.transform).toBe("translateY(-50%)");
	});

	it("follows the text as it moves down and back up", async () => {
		await mount();
		await push(bytes("reset", "one line"));
		expect(topRow()).toBe("0");
		await push(bytes("append", "\x1b[30;1Hlow"));
		expect(topRow()).toBe("20");
		await push(bytes("append", "\x1b[2J\x1b[12;1Hhigh"));
		expect(topRow()).toBe("2");
	});

	it("takes a changed screen size", async () => {
		const view = await mount();
		await push(bytes("reset", "\x1b[25;1Hlow"));
		view.rerender(<Harness view={agent({ screen: { cols: 80, rows: 50 } })} />);
		await flush();
		expect(terminals).toHaveLength(1);
		expect([terminals[0].cols, terminals[0].rows]).toEqual([80, 50]);
		await push(bytes("append", "\x1b[45;1Hlower"));
		expect(topRow()).toBe("35");
		expect(one(".rv-peek-host")!.style.transform).toBe("translateY(-70%)");
	});

	it("a character split between two chunks is drawn whole", async () => {
		await mount();
		const box = encode("╭─╮");
		await push({ ...bytes("reset", ""), bytes: box.slice(0, 4) } as never);
		await push({ ...bytes("append", ""), bytes: box.slice(4) } as never);
		expect(screenText()).toBe("╭─╮");
	});

	it("a reset clears the screen and an append before it is ignored", async () => {
		await mount();
		await push(bytes("append", "too early"));
		expect(screenText()).toBe("");
		expect(shown()).toContain("attaching to the session");

		await push(bytes("reset", "first screen"));
		// Both are queued before xterm has drawn either.
		act(() => {
			for (const listener of listeners) {
				listener(bytes("append", "\r\nqueued"));
				listener(bytes("reset", "second screen"));
			}
		});
		await flush();
		expect(screenText()).toBe("second screen");
	});

	it("an empty reset clears the screen", async () => {
		await mount();
		await push(bytes("reset", "\x1b[25;1Hgone"));
		await push(bytes("reset", ""));
		expect(screenText()).toBe("");
		expect(topRow()).toBe("0");
	});

	it("ignores bytes of another run or agent", async () => {
		await mount();
		await push(bytes("reset", "mine"));
		await push(bytes("reset", "other run", { runId: "b" }));
		await push(bytes("append", " other agent", { agent: "codex" }));
		await push({ ...lost, runId: "b" });
		await push({ ...lost, agent: "codex" });
		expect(screenText()).toBe("mine");
	});

	it("bytes that arrive before the pane is drawn are not lost", async () => {
		const view = render(<Harness view={agent()} drawn={false} />);
		await push(bytes("reset", "from the tail"));
		await push(bytes("append", "\r\nand after"));
		view.rerender(<Harness view={agent()} />);
		await flush();
		expect(screenText()).toBe("from the tail\nand after");
		expect(shown()).not.toContain("attaching");
	});

	it("holds only the last 256 KB for a pane that is not drawn", async () => {
		const view = render(<Harness view={agent()} drawn={false} />);
		const chunk = (mark: string) => `\x1b[H${mark}`.padEnd(100 * 1024, "\0");
		await push(bytes("reset", "\x1b[10;1Hdropped"));
		await push(bytes("append", chunk("dropped too")));
		await push(bytes("append", chunk("cut")));
		await push(bytes("append", chunk("kept")));
		await push(bytes("append", "\x1b[3;1Hnewest", { at: NOW - 7000 }));

		const written: number[] = [];
		const write = Terminal.prototype.write;
		vi.spyOn(Terminal.prototype, "write").mockImplementation(function (
			this: Terminal,
			data: string | Uint8Array,
			callback?: () => void,
		) {
			if (typeof data !== "string") written.push(data.length);
			write.call(this, data, callback);
		});
		view.rerender(<Harness view={agent()} />);
		await flush();

		expect(written.reduce((sum, length) => sum + length, 0)).toBe(256 * 1024);
		expect(screenText()).toBe("kept\n\nnewest");
		expect(age()).toBe("output 7s ago");
	});

	it("the peek's cursor does not blink", async () => {
		await mount();
		await push(bytes("reset", "x"));
		expect(terminals[0].options.cursorBlink).toBe(false);
		await push(bytes("append", "\x1b[5 q"));
		expect(terminals[0].options.cursorBlink).toBe(false);
		await push(bytes("append", "\x1b[?12h"));
		expect(terminals[0].options.cursorBlink).toBe(false);
	});

	it("follows the app's palette while it is open", async () => {
		document.documentElement.setAttribute("data-theme", "light");
		await mount();
		await push(bytes("reset", "x"));
		expect(terminals[0].options.theme).toEqual(terminalThemeFor("light"));
		expect(region().style.background).not.toBe("");

		await act(async () => {
			document.documentElement.setAttribute("data-theme", "warm");
		});
		expect(terminals[0].options.theme).toEqual(terminalThemeFor("warm"));
		expect(terminals).toHaveLength(1);
		expect(screenText()).toBe("x");
	});

	it("disposes its terminal on unmount", async () => {
		const view = await mount();
		await push(bytes("reset", "x"));
		view.unmount();
		expect(document.querySelector(".xterm")).toBeNull();
		await allDisposed();
		expect(disposed).toHaveLength(1);
	});

	it("survives StrictMode's double mount", async () => {
		const view = render(
			<StrictMode>
				<Harness view={agent()} />
			</StrictMode>,
		);
		await push(bytes("reset", "once"));
		expect(listeners.size).toBe(1);
		await vi.waitFor(() => expect(terminals.length - disposed.length).toBe(1));
		expect(document.querySelectorAll(".xterm")).toHaveLength(1);
		expect(screenText()).toBe("once");
		view.unmount();
		await allDisposed();
		expect(listeners.size).toBe(0);
	});
});

describe("SessionPeek states", () => {
	it.each<[AutoRunPeekStatus, string]>([
		["ended", "session ended"],
		["no-log", "no session log yet"],
		["unavailable", "session log unavailable"],
	])("a %s peek has its text and no terminal", async (peek, text) => {
		await mount(agent({ peek, alive: peek !== "ended" }));
		expect(shown()).toBe(text);
		expect(screen.queryByText(LABEL)).toBeNull();
		expect(age()).toBeNull();
		expect(terminals).toEqual([]);
	});

	it("an attached peek is labelled and is attaching until the first reset", async () => {
		await mount();
		expect(screen.getByText(LABEL)).toBeInTheDocument();
		expect(one(".rv-peek .ld")!.textContent).toBe("attaching to the session");
		expect(age()).toBeNull();
		await push(bytes("reset", "here"));
		expect(one(".rv-peek .ld")).toBeNull();
		expect(screen.getByText(LABEL)).toBeInTheDocument();
		expect(region()).toHaveAttribute("tabindex", "0");
		expect(one(".rv-peek-host")).toHaveAttribute("inert");
	});

	it("a lost log replaces the widget until the next reset", async () => {
		await mount();
		await push(bytes("reset", "before"));
		await push(lost);
		expect(shown()).toBe("session log unavailable");
		expect(screen.queryByText(LABEL)).toBeNull();
		expect(document.querySelector(".xterm")).toBeNull();
		await allDisposed();

		await push(bytes("append", "ignored"));
		expect(shown()).toBe("session log unavailable");

		await push(bytes("reset", "after"));
		expect(terminals).toHaveLength(2);
		expect(screenText()).toBe("after");
		expect(screen.getByText(LABEL)).toBeInTheDocument();
	});

	it("a log lost before the pane is drawn says so", async () => {
		const view = render(<Harness view={agent()} drawn={false} />);
		await push(lost);
		view.rerender(<Harness view={agent()} />);
		await flush();
		expect(shown()).toBe("session log unavailable");
	});

	it("output age moves from lastOutputAt to the newest chunk", async () => {
		const row = makeRow({ run: { id: "a", lastEntryAt: ago(120) } });
		const view = agent();
		function Pane({ now }: { now: number }) {
			const stream = usePeekStream("a");
			return (
				<AgentPane row={row} agent={view} now={now}>
					<SessionPeek stream={stream} agent={view} now={now} />
				</AgentPane>
			);
		}
		const rendered = render(<Pane now={NOW} />);
		const health = () => one(".rv-state")!.textContent;
		const before = health();

		await push(bytes("reset", "tail"));
		expect(age()).toBe("output 2m ago");
		await push(bytes("append", "new", { at: NOW - 4000 }));
		expect(age()).toBe("output 4s ago");
		await push(bytes("reset", "again"));
		expect(age()).toBe("output 4s ago");
		rendered.rerender(<Pane now={NOW + 60_000} />);
		expect(age()).toBe("output 1m ago");
		expect(health()).toBe(before.replace("2m", "3m"));
		expect(one(".rv-state")!.className).toBe("rv-state hw hw--working");
	});

	it("a session that ended and started again counts from its own last output", async () => {
		const { rerender } = await mount();
		await push(bytes("reset", "old"));
		await push(bytes("append", " output", { at: NOW - 5000 }));
		await push(closed);
		rerender(<Harness view={agent({ peek: "ended" })} />);
		expect(shown()).toBe("session ended");

		rerender(<Harness view={agent({ lastOutputAt: ago(30) })} />);
		await flush();
		expect(shown()).toContain("attaching to the session");
		expect(screenText()).toBe("");
		await push(bytes("reset", "new"));
		expect(screenText()).toBe("new");
		expect(age()).toBe("output 30s ago");
		await push(bytes("append", " output", { at: NOW - 2000 }));
		expect(age()).toBe("output 2s ago");
	});

	it("a session that is replaced while it is shown leaves neither its screen nor its time", async () => {
		const { rerender } = await mount();
		await push(bytes("reset", "old"));
		await push(bytes("append", " output", { at: NOW - 5000 }));
		rerender(<Harness view={agent({ lastOutputAt: ago(30) })} />);
		await push(closed);
		expect(shown()).toContain("attaching to the session");
		expect(screenText()).toBe("");
		await push(bytes("append", "late"));
		await push(bytes("reset", "new"));
		expect(screenText()).toBe("new");
		expect(age()).toBe("output 30s ago");
	});

	it("a pane drawn after its session closed gets none of its bytes", async () => {
		const { rerender } = render(<Harness view={agent()} drawn={false} />);
		await push(bytes("reset", "old"));
		await push(bytes("append", " output"));
		await push(closed);
		await push(bytes("append", " late"));
		rerender(<Harness view={agent()} />);
		await flush();
		expect(shown()).toContain("attaching to the session");
		expect(screenText()).toBe("");
	});

	it("a log that was lost counts from the last output again", async () => {
		await mount(agent({ lastOutputAt: ago(30) }));
		await push(bytes("reset", "old"));
		await push(bytes("append", " output", { at: NOW - 5000 }));
		await push(lost);
		await push(bytes("reset", "new"));
		expect(age()).toBe("output 30s ago");
	});

	it("says nothing of output when none is known", async () => {
		await mount(agent({ lastOutputAt: null }));
		await push(bytes("reset", "tail"));
		expect(age()).toBeNull();
		await push(bytes("append", "new"));
		expect(age()).toBe("output 1s ago");
	});
});

describe("SessionPeek is read-only", () => {
	it("typing and pasting call nothing", async () => {
		await mount();
		// The stream asks to be told the cursor's place and the terminal's kind.
		await push(bytes("reset", "ready\x1b[6n\x1b[5n\x1b[c"));
		const subscribed = calls.length;
		const textarea = one(".rv-peek textarea")!;
		for (const target of [region(), textarea]) {
			fireEvent.keyDown(target, { key: "a", code: "KeyA", keyCode: 65 });
			fireEvent.keyPress(target, { key: "a", charCode: 97 });
			fireEvent.keyDown(target, { key: "Enter", keyCode: 13 });
			fireEvent.input(target, { data: "a", inputType: "insertText" });
			fireEvent.paste(target, {
				clipboardData: { getData: () => "rm -rf" },
			});
		}
		await flush();
		expect(calls).toHaveLength(subscribed);
		expect(screenText()).toBe("ready");
		expect(textarea.closest("[inert]")).not.toBeNull();
	});

	it("listens to nothing the terminal sends", async () => {
		const onData = vi.fn();
		const onBinary = vi.fn();
		for (const [key, spy] of [
			["onData", onData],
			["onBinary", onBinary],
		] as const) {
			// The casts only quiet the types: a getter's value here is an event.
			vi.spyOn(Terminal.prototype, key as "cols", "get").mockReturnValue(
				spy as never,
			);
		}
		await mount();
		await push(bytes("reset", "x\x1b[6n"));
		expect(onData).not.toHaveBeenCalled();
		expect(onBinary).not.toHaveBeenCalled();
		expect(terminals[0].options.disableStdin).toBe(true);
	});
});

describe("views and paths", () => {
	it("no call made by the views carries a path", async () => {
		const whisper = fakeWhisper();
		whisper.add("t-1", 60);
		const row = makeRow({ run: { id: "a" } });
		const state: AutoRunsState = {
			kind: "ready",
			runs: [row],
			readAt: NOW,
			shownRoot: "/state/root",
		};
		const detail: AutoRunDetail = {
			run: row.run,
			agents: [agent(), agent({}, "codex")],
			phases: [
				{
					name: "plan-execution",
					startedAt: ago(600),
					endedAt: null,
					outcome: null,
					turns: ["t-1", "t-2"].map((id) => ({
						id,
						agent: "claude",
						role: "implementer",
						round: 1,
						startedAt: ago(300),
						endedAt: null,
						entryCount: 60,
						summary: id,
					})),
				},
			],
			history: [],
		};
		let sendDetail = () => {};
		answers["autoRuns.onRunDetail"] = (cb: (event: unknown) => void) => {
			sendDetail = () => cb({ runId: "a", ok: true, readAt: NOW, detail });
			return () => {};
		};
		answers["autoRuns.readTurn"] = whisper.read;
		answers["autoRuns.getState"] = async () => state;
		answers["insights.memory.onStatus"] = () => () => {};

		const click = async (el: Element) => {
			fireEvent.click(el);
			await flush();
		};
		render(<RunsView host="overlay" state={state} initialRunId={null} />);
		await flush();
		await click(one("[data-run-id]")!);
		await act(async () => sendDetail());
		await push(bytes("reset", "/etc/passwd"));
		await click(one('.tlt[data-turn="t-2"] > .tl-hd')!);
		await click(one(".tle.more")!);
		await click(one(".rv-top .idb-act")!);
		await click(one(".rv-back")!);

		const names = new Set(calls.map((call) => call.name));
		for (const name of [
			"autoRuns.setView",
			"autoRuns.readTurn",
			"autoRuns.jump",
			"autoRuns.onPeek",
		]) {
			expect(names).toContain(name);
		}
		expect(
			calls.filter((call) => call.name === "autoRuns.readTurn").length,
		).toBeGreaterThan(1);
		const strings: string[] = [];
		const collect = (value: unknown) => {
			if (typeof value === "string") strings.push(value);
			else if (value && typeof value === "object") {
				Object.values(value).forEach(collect);
			}
		};
		for (const call of calls) collect(call.args);
		expect(strings).toContain("a");
		expect(strings.filter((value) => /[/\\]/.test(value))).toEqual([]);
	});
});
