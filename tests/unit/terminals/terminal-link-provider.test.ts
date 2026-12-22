import type { ILink, Terminal } from "xterm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	ResolveTerminalLinksSchema,
	type TerminalLinkResolution,
} from "../../../shared/contracts/commands";
import {
	createTerminalLinkProvider,
	LINK_ARMED_CLASS,
	type TerminalLinkContext,
} from "../../../src/features/terminals/logic/terminal-link-provider";

const ROOT = "/Users/me/repo";
const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣＀-｠]/u;

type FakeRow = { text: string; wrapped?: boolean };

/** Splits `text` into soft-wrapped rows of `cols` characters. */
function wrap(text: string, cols: number): FakeRow[] {
	const rows: FakeRow[] = [];
	for (let at = 0; at < text.length; at += cols) {
		rows.push({ text: text.slice(at, at + cols), wrapped: at > 0 });
	}
	return rows;
}

function fakeLine(row: FakeRow, cols: number) {
	const cells: { chars: string; width: number }[] = [];
	for (const char of row.text) {
		const width = WIDE.test(char) ? 2 : 1;
		cells.push({ chars: char, width });
		if (width === 2) cells.push({ chars: "", width: 0 });
	}
	while (cells.length < cols) cells.push({ chars: "", width: 1 });
	return {
		isWrapped: row.wrapped === true,
		length: cols,
		getCell: (x: number) =>
			cells[x] && {
				getChars: () => cells[x].chars,
				getWidth: () => cells[x].width,
			},
	};
}

function fakeTerm(rows: FakeRow[], cols = 40) {
	const term = {
		cols,
		element: document.createElement("div"),
		buffer: {
			active: {
				get length() {
					return rows.length;
				},
				getLine: (y: number) => (rows[y] ? fakeLine(rows[y], cols) : undefined),
			},
		},
	};
	return { term: term as unknown as Terminal, rows, element: term.element };
}

type Deferred = {
	settle(answers: TerminalLinkResolution[]): Promise<void>;
};

function setup(rows: FakeRow[], cols = 40) {
	const fake = fakeTerm(rows, cols);
	const onOpen = vi.fn();
	const context: TerminalLinkContext = {
		workspaceId: "ws",
		worktreeId: "wt",
		worktreeRoot: ROOT,
		onOpen,
	};
	const deferred: Deferred[] = [];
	const answers: TerminalLinkResolution[][] = [];
	const resolve = vi.fn((..._args: unknown[]) => {
		const next = answers.shift();
		if (next) return Promise.resolve(next);
		return new Promise<TerminalLinkResolution[]>((done) => {
			deferred.push({
				settle: async (value) => {
					done(value);
					await flush();
				},
			});
		});
	});
	const provider = createTerminalLinkProvider({
		term: fake.term,
		context,
		resolve: resolve as never,
		isModifier: (event) => event.metaKey,
		document,
	});
	const provide = (y = 1): ILink[] => {
		let links: ILink[] | undefined;
		provider.provideLinks(y, (result) => {
			links = result;
		});
		return links ?? [];
	};
	return {
		...fake,
		provider,
		resolve,
		onOpen,
		deferred,
		/** Queue the answer for the next `resolve` call. */
		answerNext: (value: TerminalLinkResolution[]) => answers.push(value),
		provide,
		link: (text: string, y = 1) => {
			const found = provide(y).find((link) => link.text === text);
			if (!found) throw new Error(`no link ${text}`);
			return found;
		},
	};
}

const flush = async () => {
	for (let i = 0; i < 5; i++) await Promise.resolve();
};
const mouse = (metaKey = false) => ({ metaKey }) as MouseEvent;
const hit = (value: string, relativePath = value): TerminalLinkResolution => ({
	kind: "path",
	value,
	relativePath,
});
const dec = (link: ILink) => link.decorations!;

const live: Array<{ dispose(): void }> = [];
afterEach(() => {
	for (const provider of live.splice(0)) provider.dispose();
	vi.restoreAllMocks();
	vi.useRealTimers();
});
function setupLive(rows: FakeRow[], cols?: number) {
	const made = setup(rows, cols);
	live.push(made.provider);
	return made;
}

describe("terminal link provider", () => {
	it("provideLinks makes no IPC call and returns one undecorated link per candidate", () => {
		const t = setupLive(
			[{ text: "see src/app/" }, { text: "App.tsx:3 ok", wrapped: true }],
			12,
		);
		const links = t.provide(2);
		expect(t.resolve).not.toHaveBeenCalled();
		expect(links.map((l) => l.text)).toEqual([
			"see",
			"src/app/App.tsx:3",
			"ok",
		]);
		for (const link of links) {
			expect(link.decorations).toEqual({
				underline: false,
				pointerCursor: false,
			});
		}
		expect(links[1].range).toEqual({
			start: { x: 5, y: 1 },
			end: { x: 9, y: 2 },
		});
	});

	it("provider sends every candidate of the line in one request", async () => {
		const names = Array.from({ length: 69 }, (_, i) =>
			i === 3 ? `d/f${i}.ts:9` : `d/f${i}.ts`,
		);
		const t = setupLive(wrap([...names, "a/z/last.ts"].join(" "), 40));
		t.answerNext([hit("z/last.ts")]);
		const last = t.link("a/z/last.ts", 1);
		last.hover!(mouse(), last.text);
		await flush();
		expect(t.resolve).toHaveBeenCalledTimes(1);
		const items = (t.resolve.mock.calls[0] as unknown[])[2] as {
			value: string;
		}[];
		expect(items).toHaveLength(71);
		expect(items.some((i) => i.value.includes(":"))).toBe(false);
		expect(dec(last).underline).toBe(true);
	});

	it("sends no request when no candidate survives classification", () => {
		const t = setupLive([{ text: "/etc/hosts ../../x" }]);
		expect(t.provide()).toEqual([]);
		expect(t.resolve).not.toHaveBeenCalled();
	});

	it("only accepted candidates become links", async () => {
		const t = setupLive([{ text: "this and/or that" }]);
		t.answerNext([]);
		const link = t.link("and/or");
		link.hover!(mouse(true), link.text);
		await flush();
		expect(t.resolve.mock.calls[0][2]).toEqual(
			expect.arrayContaining([{ kind: "path", value: "and/or" }]),
		);
		expect(dec(link).underline).toBe(false);
		link.activate(mouse(true), link.text);
		await flush();
		expect(t.onOpen).not.toHaveBeenCalled();
	});

	it("verification runs on every hover", async () => {
		const t = setupLive([{ text: "x src/a.ts" }]);
		const link = t.link("src/a.ts");
		t.answerNext([]);
		link.hover!(mouse(), link.text);
		await flush();
		expect(dec(link).underline).toBe(false);
		link.leave!(mouse(), link.text);
		t.answerNext([hit("src/a.ts")]);
		link.hover!(mouse(), link.text);
		await flush();
		expect(t.resolve).toHaveBeenCalledTimes(2);
		expect(dec(link).underline).toBe(true);
	});

	it("re-entering with the very same mouse event on the same link object still asks again", async () => {
		const t = setupLive([{ text: "x src/a.ts" }]);
		const link = t.link("src/a.ts");
		const event = mouse();
		t.answerNext([]);
		link.hover!(event, link.text);
		await flush();
		link.leave!(event, link.text);
		t.answerNext([hit("src/a.ts")]);
		link.hover!(event, link.text);
		await flush();
		expect(t.resolve).toHaveBeenCalledTimes(2);
		expect(dec(link).underline).toBe(true);
	});

	describe("a held earlier miss does not suppress the newer hover", () => {
		async function twoHovers() {
			const t = setupLive([{ text: "x src/a.ts" }]);
			const link = t.link("src/a.ts");
			link.hover!(mouse(), link.text);
			link.leave!(mouse(), link.text);
			link.hover!(mouse(), link.text);
			expect(t.resolve).toHaveBeenCalledTimes(2);
			return { t, link };
		}

		it("request 2 hit, then request 1 miss: underlined", async () => {
			const { t, link } = await twoHovers();
			await t.deferred[1].settle([hit("src/a.ts")]);
			await t.deferred[0].settle([]);
			expect(dec(link).underline).toBe(true);
		});

		it("request 1 miss, then request 2 hit: underlined", async () => {
			const { t, link } = await twoHovers();
			await t.deferred[0].settle([]);
			await t.deferred[1].settle([hit("src/a.ts")]);
			expect(dec(link).underline).toBe(true);
		});

		it("both misses: not underlined", async () => {
			const { t, link } = await twoHovers();
			await t.deferred[1].settle([]);
			await t.deferred[0].settle([]);
			expect(dec(link).underline).toBe(false);
		});

		it("request 1 hit arriving after request 2 was made does not decorate", async () => {
			const { t, link } = await twoHovers();
			await t.deferred[0].settle([hit("src/a.ts")]);
			expect(dec(link).underline).toBe(false);
		});
	});

	it("a link with wide characters before it spans the right cells", () => {
		const t = setupLive([{ text: "日本 src/a.ts" }], 20);
		const link = t.link("src/a.ts");
		expect(link.range).toEqual({
			start: { x: 6, y: 1 },
			end: { x: 13, y: 1 },
		});
	});

	it("hover without the modifier underlines and hints; leave clears all three", async () => {
		const t = setupLive([{ text: "x src/a.ts" }]);
		t.element.classList.add("keep");
		t.answerNext([hit("src/a.ts")]);
		const link = t.link("src/a.ts");
		link.hover!(mouse(), link.text);
		await flush();
		expect(dec(link)).toEqual({ underline: true, pointerCursor: false });
		expect(t.element.title).toBe("Ctrl-click to open");
		link.leave!(mouse(), link.text);
		expect(dec(link)).toEqual({ underline: false, pointerCursor: false });
		expect(t.element.hasAttribute("title")).toBe(false);
		expect(t.element.classList.contains(LINK_ARMED_CLASS)).toBe(false);
	});

	it("names the command key on a Mac", async () => {
		vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
		const t = setupLive([{ text: "x src/a.ts" }]);
		t.answerNext([hit("src/a.ts")]);
		const link = t.link("src/a.ts");
		link.hover!(mouse(), link.text);
		await flush();
		expect(t.element.title).toBe("⌘-click to open");
	});

	it("modifier down while hovering arms the link and asks again; keyup disarms", async () => {
		const t = setupLive([{ text: "x src/a.ts" }]);
		t.answerNext([hit("src/a.ts")]);
		const link = t.link("src/a.ts");
		link.hover!(mouse(), link.text);
		await flush();
		t.answerNext([hit("src/a.ts")]);
		document.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Meta", metaKey: true }),
		);
		await flush();
		expect(t.resolve).toHaveBeenCalledTimes(2);
		expect(dec(link)).toEqual({ underline: true, pointerCursor: true });
		expect(t.element.classList.contains(LINK_ARMED_CLASS)).toBe(true);
		document.dispatchEvent(new KeyboardEvent("keyup", { key: "Meta" }));
		expect(dec(link)).toEqual({ underline: true, pointerCursor: false });
		expect(t.element.classList.contains(LINK_ARMED_CLASS)).toBe(false);
	});

	it("holding the modifier (key repeat) asks only once", async () => {
		const t = setupLive([{ text: "x src/a.ts" }]);
		t.answerNext([hit("src/a.ts")]);
		const link = t.link("src/a.ts");
		link.hover!(mouse(), link.text);
		await flush();
		for (let i = 0; i < 3; i++) {
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Meta", metaKey: true }),
			);
		}
		expect(t.resolve).toHaveBeenCalledTimes(2);
	});

	it("moving the pointer without a link under it never asks", () => {
		const t = setupLive([{ text: "x src/a.ts" }]);
		t.provide();
		document.dispatchEvent(
			new KeyboardEvent("keydown", { key: "Meta", metaKey: true }),
		);
		expect(t.resolve).not.toHaveBeenCalled();
	});

	it("activate without the modifier does nothing; with it opens with the position", async () => {
		const t = setupLive([{ text: "x src/a.ts:12:7" }]);
		t.answerNext([hit("src/a.ts")]);
		const link = t.link("src/a.ts:12:7");
		link.hover!(mouse(), link.text);
		await flush();
		link.activate(mouse(false), link.text);
		expect(t.onOpen).not.toHaveBeenCalled();
		link.activate(mouse(true), link.text);
		expect(t.onOpen).toHaveBeenCalledExactlyOnceWith({
			relativePath: "src/a.ts",
			line: 12,
			column: 7,
		});
	});

	describe("a modifier-click while verification is pending", () => {
		async function pending(text = "x src/a.ts") {
			const t = setupLive([{ text }]);
			const link = t.link(text.slice(2));
			link.hover!(mouse(), link.text);
			return { t, link };
		}

		it("opens once when accepted", async () => {
			const { t, link } = await pending();
			link.activate(mouse(true), link.text);
			expect(t.onOpen).not.toHaveBeenCalled();
			await t.deferred[0].settle([hit("src/a.ts")]);
			expect(t.onOpen).toHaveBeenCalledTimes(1);
			await flush();
			expect(t.onOpen).toHaveBeenCalledTimes(1);
		});

		it("never opens for a plain click that is pending, then accepted", async () => {
			const { t, link } = await pending();
			link.activate(mouse(false), link.text);
			await t.deferred[0].settle([hit("src/a.ts")]);
			expect(t.onOpen).not.toHaveBeenCalled();
		});

		it("never opens when the answer is no", async () => {
			const { t, link } = await pending();
			link.activate(mouse(true), link.text);
			await t.deferred[0].settle([]);
			expect(t.onOpen).not.toHaveBeenCalled();
		});

		it("never opens when the provider is disposed before the answer", async () => {
			const { t, link } = await pending();
			link.activate(mouse(true), link.text);
			t.provider.dispose();
			await t.deferred[0].settle([hit("src/a.ts")]);
			expect(t.onOpen).not.toHaveBeenCalled();
		});

		it("opens only the later link when a second is clicked before the first answers", async () => {
			const t = setupLive([{ text: "src/a.ts src/b.ts" }]);
			const a = t.link("src/a.ts");
			const b = t.link("src/b.ts");
			a.hover!(mouse(), a.text);
			a.activate(mouse(true), a.text);
			a.leave!(mouse(), a.text);
			b.hover!(mouse(), b.text);
			b.activate(mouse(true), b.text);
			await t.deferred[0].settle([hit("src/a.ts"), hit("src/b.ts")]);
			expect(t.onOpen).toHaveBeenCalledExactlyOnceWith({
				relativePath: "src/b.ts",
				line: null,
				column: null,
			});
		});
	});

	it("an a/-prefixed candidate links to the as-written path when both forms resolve", async () => {
		const t = setupLive([{ text: "--- a/src/x.ts" }]);
		t.answerNext([hit("src/x.ts"), hit("a/src/x.ts")]);
		const link = t.link("a/src/x.ts");
		link.hover!(mouse(), link.text);
		await flush();
		link.activate(mouse(true), link.text);
		expect(t.onOpen).toHaveBeenCalledWith(
			expect.objectContaining({ relativePath: "a/src/x.ts" }),
		);
	});

	it("a name and a path that share text are told apart by kind", async () => {
		const t = setupLive([{ text: "x README" }]);
		t.answerNext([{ kind: "path", value: "README", relativePath: "wrong" }]);
		const link = t.link("README");
		link.hover!(mouse(), link.text);
		await flush();
		expect(dec(link).underline).toBe(false);
	});

	describe("stale answers decorate nothing", () => {
		it("after the pointer left", async () => {
			const t = setupLive([{ text: "x src/a.ts" }]);
			const link = t.link("src/a.ts");
			link.hover!(mouse(), link.text);
			link.leave!(mouse(), link.text);
			await t.deferred[0].settle([hit("src/a.ts")]);
			expect(dec(link).underline).toBe(false);
			expect(t.element.hasAttribute("title")).toBe(false);
		});

		it("after the row changed", async () => {
			const t = setupLive([{ text: "x src/a.ts" }]);
			const link = t.link("src/a.ts");
			link.hover!(mouse(), link.text);
			t.rows[0] = { text: "y other.ts" };
			await t.deferred[0].settle([hit("src/a.ts")]);
			expect(dec(link).underline).toBe(false);
		});

		it("after the row changed, a pending modifier-click does not open", async () => {
			const t = setupLive([{ text: "x src/a.ts" }]);
			const link = t.link("src/a.ts");
			link.hover!(mouse(), link.text);
			link.activate(mouse(true), link.text);
			t.rows[0] = { text: "y other.ts" };
			await t.deferred[0].settle([hit("src/a.ts")]);
			expect(t.onOpen).not.toHaveBeenCalled();
		});

		it("after the terminal was disposed", async () => {
			const t = setupLive([{ text: "x src/a.ts" }]);
			const link = t.link("src/a.ts");
			link.hover!(mouse(), link.text);
			t.provider.dispose();
			await t.deferred[0].settle([hit("src/a.ts")]);
			expect(dec(link).underline).toBe(false);
		});

		it("when a newer request for the same hover (modifier down) is the one that counts", async () => {
			const t = setupLive([{ text: "x src/a.ts" }]);
			const link = t.link("src/a.ts");
			link.hover!(mouse(), link.text);
			document.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Meta", metaKey: true }),
			);
			await t.deferred[0].settle([hit("src/a.ts")]);
			expect(dec(link).underline).toBe(false);
			await t.deferred[1].settle([]);
			expect(dec(link).underline).toBe(false);
		});

		it("a rejected request leaves the link plain", async () => {
			const t = setupLive([{ text: "x src/a.ts" }]);
			t.resolve.mockImplementationOnce(() => Promise.reject(new Error("no")));
			const link = t.link("src/a.ts");
			link.hover!(mouse(), link.text);
			await flush();
			expect(dec(link).underline).toBe(false);
		});
	});

	describe("a redraw of the hovered row", () => {
		it("re-enters the link with the same mouse event and a new link object without asking again", async () => {
			const t = setupLive([{ text: "x src/a.ts" }]);
			t.answerNext([hit("src/a.ts")]);
			const event = mouse();
			const first = t.link("src/a.ts");
			first.hover!(event, first.text);
			await flush();
			first.leave!(event, first.text);
			const second = t.link("src/a.ts");
			second.hover!(event, second.text);
			await flush();
			expect(t.resolve).toHaveBeenCalledTimes(1);
			expect(dec(second).underline).toBe(true);
			expect(t.element.title).not.toBe("");
		});

		it("lands a pending answer on the new link object", async () => {
			const t = setupLive([{ text: "x src/a.ts" }]);
			const event = mouse();
			const first = t.link("src/a.ts");
			first.hover!(event, first.text);
			first.leave!(event, first.text);
			const second = t.link("src/a.ts");
			second.hover!(event, second.text);
			await t.deferred[0].settle([hit("src/a.ts")]);
			expect(t.resolve).toHaveBeenCalledTimes(1);
			expect(dec(second).underline).toBe(true);
			expect(dec(first).underline).toBe(false);
		});

		it("a changed row is a new entry and asks again", async () => {
			const t = setupLive([{ text: "x src/a.ts" }]);
			const event = mouse();
			const first = t.link("src/a.ts");
			first.hover!(event, first.text);
			first.leave!(event, first.text);
			t.rows[0] = { text: "x src/a.ts then more" };
			const second = t.link("src/a.ts");
			second.hover!(event, second.text);
			expect(t.resolve).toHaveBeenCalledTimes(2);
		});
	});

	describe("one answer serves the words of a line", () => {
		const enter = (link: ILink) => link.hover!(mouse(), link.text);
		const exit = (link: ILink) => link.leave!(mouse(), link.text);

		it("asks once for a sweep across the line, joining the pending request", async () => {
			const t = setupLive([{ text: "see src/a.ts and src/b.ts" }]);
			for (const text of ["see", "src/a.ts", "and"]) {
				const link = t.link(text);
				enter(link);
				exit(link);
			}
			const last = t.link("src/b.ts");
			enter(last);
			expect(t.resolve).toHaveBeenCalledTimes(1);
			await t.deferred[0].settle([hit("src/b.ts")]);
			expect(dec(last).underline).toBe(true);
		});

		it("reuses an answer that already arrived", async () => {
			const t = setupLive([{ text: "see src/a.ts" }]);
			t.answerNext([hit("src/a.ts")]);
			const see = t.link("see");
			enter(see);
			await flush();
			exit(see);
			const link = t.link("src/a.ts");
			enter(link);
			await flush();
			expect(t.resolve).toHaveBeenCalledTimes(1);
			expect(dec(link).underline).toBe(true);
		});

		it("asks for itself when the answer that arrived has no link for this word", async () => {
			const t = setupLive([{ text: "see src/a.ts" }]);
			t.answerNext([]);
			const see = t.link("see");
			enter(see);
			await flush();
			exit(see);
			t.answerNext([hit("src/a.ts")]);
			const link = t.link("src/a.ts");
			enter(link);
			await flush();
			expect(t.resolve).toHaveBeenCalledTimes(2);
			expect(dec(link).underline).toBe(true);
		});

		it("asks again once the answer is a few seconds old", async () => {
			vi.useFakeTimers({ toFake: ["Date"] });
			const t = setupLive([{ text: "see src/a.ts" }]);
			t.answerNext([hit("src/a.ts")]);
			const see = t.link("see");
			enter(see);
			await flush();
			exit(see);
			vi.setSystemTime(Date.now() + 5_000);
			enter(t.link("src/a.ts"));
			expect(t.resolve).toHaveBeenCalledTimes(2);
		});

		it("asks again for a word that already used the answer", async () => {
			const t = setupLive([{ text: "src/a.ts src/b.ts" }]);
			t.answerNext([hit("src/a.ts"), hit("src/b.ts")]);
			const first = t.link("src/a.ts");
			enter(first);
			await flush();
			exit(first);
			const other = t.link("src/b.ts");
			enter(other);
			exit(other);
			expect(t.resolve).toHaveBeenCalledTimes(1);
			t.answerNext([hit("src/a.ts")]);
			const again = t.link("src/a.ts");
			enter(again);
			await flush();
			expect(t.resolve).toHaveBeenCalledTimes(2);
			expect(dec(again).underline).toBe(true);
		});

		it("does not reuse a failed request", async () => {
			const t = setupLive([{ text: "see src/a.ts" }]);
			t.resolve.mockImplementationOnce(() => Promise.reject(new Error("no")));
			const see = t.link("see");
			enter(see);
			await flush();
			exit(see);
			t.answerNext([hit("src/a.ts")]);
			const link = t.link("src/a.ts");
			enter(link);
			await flush();
			expect(t.resolve).toHaveBeenCalledTimes(2);
			expect(dec(link).underline).toBe(true);
		});
	});

	it("a drive-like token does not cost the other paths of its line their links", async () => {
		const t = setupLive(
			[{ text: "docker run -v ./a:/app -f docker/Dockerfile" }],
			60,
		);
		const link = t.link("docker/Dockerfile");
		link.hover!(mouse(), link.text);
		const [workspaceId, worktreeId, candidates] = t.resolve.mock.calls[0];
		expect(
			ResolveTerminalLinksSchema.safeParse({
				workspaceId,
				worktreeId,
				candidates,
			}).success,
		).toBe(true);
		expect(candidates).toContainEqual({
			kind: "path",
			value: "docker/Dockerfile",
		});
	});

	it("a wrapped tool call links only the path inside it", () => {
		const t = setupLive([{ text: "Update(src/a.ts)" }]);
		const [link] = t.provide();
		expect(link.text).toBe("src/a.ts");
		expect(link.range).toEqual({
			start: { x: 8, y: 1 },
			end: { x: 15, y: 1 },
		});
	});

	it("a key=path token opens the file named by the full token when that is the one that exists", async () => {
		const t = setupLive([{ text: "year=2024/part.csv" }]);
		t.answerNext([hit("year=2024/part.csv")]);
		const [link] = t.provide();
		link.hover!(mouse(), link.text);
		await flush();
		link.activate(mouse(true), link.text);
		expect(t.onOpen).toHaveBeenCalledWith(
			expect.objectContaining({ relativePath: "year=2024/part.csv" }),
		);
	});

	describe("a very long wrapped run", () => {
		const COLS = 40;
		const ROWS = 3000;
		/** Every row is a full 40 cells: a path that names its row, then filler. */
		const longRun = () =>
			Array.from({ length: ROWS }, (_, index) => ({
				text: `src/f${String(index).padStart(4, "0")}.ts `.padEnd(COLS, " x"),
				wrapped: index > 0,
			}));

		it("reads only the rows near the pointer", () => {
			const t = setupLive(longRun(), COLS);
			const getLine = vi.spyOn(t.term.buffer.active, "getLine");
			t.provide(1501);
			const read = getLine.mock.calls.map(([y]) => y);
			expect(Math.min(...read)).toBeGreaterThan(1300);
			expect(Math.max(...read)).toBeLessThan(1700);
		});

		it("maps a link in the middle of the run to its own cells", () => {
			const t = setupLive(longRun(), COLS);
			expect(t.link("src/f1500.ts", 1501).range).toEqual({
				start: { x: 1, y: 1501 },
				end: { x: 12, y: 1501 },
			});
		});

		it("caps the request and still links the hovered row", async () => {
			const t = setupLive(longRun(), COLS);
			t.answerNext([hit("src/f1500.ts")]);
			const link = t.link("src/f1500.ts", 1501);
			link.hover!(mouse(), link.text);
			await flush();
			const sent = t.resolve.mock.calls[0][2] as unknown[];
			expect(sent.length).toBeLessThanOrEqual(200);
			expect(dec(link).underline).toBe(true);
		});

		it("offers no link for a token cut off by the edge of the window", () => {
			const t = setupLive(wrap(`${"d/".repeat(6000)}a.ts`, COLS), COLS);
			expect(t.provide(150)).toEqual([]);
		});
	});

	it("removes every document and window listener it added when disposed", () => {
		const docAdd = vi.spyOn(document, "addEventListener");
		const docRemove = vi.spyOn(document, "removeEventListener");
		const winAdd = vi.spyOn(window, "addEventListener");
		const winRemove = vi.spyOn(window, "removeEventListener");
		try {
			const t = setupLive([{ text: "x src/a.ts" }]);
			const added = (spy: typeof docAdd) =>
				spy.mock.calls.filter(([type]) =>
					["keydown", "keyup", "blur"].includes(type),
				);
			expect(added(docAdd).map(([type]) => type)).toEqual(["keydown", "keyup"]);
			expect(added(winAdd).map(([type]) => type)).toEqual(["blur"]);

			t.provider.dispose();
			for (const [type, handler] of [...added(docAdd), ...added(winAdd)]) {
				const removed = [...docRemove.mock.calls, ...winRemove.mock.calls];
				expect(removed).toContainEqual([type, handler]);
			}
		} finally {
			for (const spy of [docAdd, docRemove, winAdd, winRemove]) {
				spy.mockRestore();
			}
		}
	});
});
