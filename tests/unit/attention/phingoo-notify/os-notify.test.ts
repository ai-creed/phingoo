// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	createNotifier,
	defaultChannels,
	osc777,
	osc9,
	parseChannels,
	plain,
	type Notice,
} from "../../../../tools/phingoo-notify/src/os-notify";

const notice: Notice = {
	state: "waiting",
	title: "Claude Code needs you — repo",
	body: "Do you want to proceed?",
};

function harness(platform: NodeJS.Platform, env: Record<string, string> = {}) {
	const written: string[] = [];
	const spawned: [string, string[]][] = [];
	return {
		written,
		spawned,
		deps: {
			platform,
			env,
			writeTerminal: (s: string) => void written.push(s),
			spawn: (c: string, a: string[]) => void spawned.push([c, a]),
		},
	};
}

describe("phingoo-notify channels", () => {
	it("writes the bell and the terminal notification escapes", () => {
		const h = harness("linux");
		createNotifier(["bell", "osc9", "osc777"], h.deps)(notice);
		expect(h.written).toEqual([
			"\u0007",
			"\u001b]9;Claude Code needs you — repo: Do you want to proceed?\u0007",
			"\u001b]777;notify;Claude Code needs you — repo;Do you want to proceed?\u0007",
		]);
		expect(h.spawned).toEqual([]);
	});

	it("uses notify-send on Linux and osascript on macOS, nothing on Windows", () => {
		const linux = harness("linux");
		createNotifier(["os"], linux.deps)(notice);
		expect(linux.spawned).toEqual([
			[
				"notify-send",
				["-a", "Phingoo", "-u", "critical", "--", notice.title, notice.body],
			],
		]);
		const mac = harness("darwin");
		createNotifier(["os"], mac.deps)({ ...notice, body: 'say "hi" \\ now' });
		expect(mac.spawned[0][0]).toBe("osascript");
		expect(mac.spawned[0][1][1]).toBe(
			'display notification "say \\"hi\\" \\\\ now" with title "Claude Code needs you — repo"',
		);
		const win = harness("win32");
		createNotifier(["os", "bell"], win.deps)(notice);
		expect(win.spawned).toEqual([]);
		expect(win.written).toEqual(["\u0007"]);
	});

	it("cannot be used to inject escape sequences through a prompt's text", () => {
		const evil: Notice = {
			state: "waiting",
			title: "t;x",
			body: "a\u001b]0;pwned\u0007b\nc",
		};
		expect(osc9(evil)).toBe("\u001b]9;t;x: a ]0;pwned b c\u0007");
		expect(osc777(evil)).toBe("\u001b]777;notify;t,x;a ]0;pwned b c\u0007");
		expect(plain("x".repeat(500)).length).toBe(200);
	});

	it("wraps escapes for tmux passthrough", () => {
		const h = harness("linux", { TMUX: "/tmp/tmux-1/default,1,0" });
		createNotifier(["osc9"], h.deps)(notice);
		expect(h.written[0].startsWith("\u001bPtmux;\u001b\u001b]9;")).toBe(true);
		expect(h.written[0].endsWith("\u0007\u001b\\")).toBe(true);
	});

	it("a failing helper never throws", () => {
		const h = harness("linux");
		h.deps.spawn = () => {
			throw new Error("ENOENT");
		};
		expect(() => createNotifier(["os", "bell"], h.deps)(notice)).not.toThrow();
		expect(h.written).toEqual(["\u0007"]);
	});

	it("picks defaults by terminal and parses --notify", () => {
		expect(defaultChannels({})).toEqual(["os", "bell"]);
		expect(defaultChannels({ TERM_PROGRAM: "iTerm.app" })).toEqual([
			"os",
			"bell",
			"osc9",
		]);
		expect(defaultChannels({ VTE_VERSION: "7600" })).toEqual([
			"os",
			"bell",
			"osc777",
		]);
		expect(parseChannels("bell, osc9")).toEqual(["bell", "osc9"]);
		expect(parseChannels("none")).toEqual([]);
		expect(() => parseChannels("smoke")).toThrow(
			/unknown notification channel/,
		);
	});
});
