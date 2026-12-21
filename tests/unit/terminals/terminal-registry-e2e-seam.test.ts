// The harness must load before xterm (it stubs canvas for xterm's module body).
import {
	installXtermJsdomPolyfills,
	disposeAfterRender,
} from "./helpers/xterm-jsdom";
import { Terminal } from "xterm";
import { FitAddon } from "@xterm/addon-fit";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
	createTerminalRegistry,
	PARKING_HOST_ATTR,
	type TerminalRegistry,
	type TerminalRegistryDeps,
} from "../../../src/features/terminals/logic/terminal-registry";
import { terminals } from "../../../src/lib/desktop-client";
import { makeManualFrames } from "./helpers/manual-frames";

type Seam = {
	logicalLines(sessionId: string): string[];
};
type SeamWindow = Record<string, unknown>;

const win = window as unknown as SeamWindow;
const createdTerms: Terminal[] = [];

function makeRegistry(): TerminalRegistry {
	return createTerminalRegistry({
		createTerminal: () => {
			const term = new Terminal({ cols: 10, rows: 5, scrollback: 50 });
			const fitAddon = new FitAddon();
			term.loadAddon(fitAddon);
			createdTerms.push(term);
			return { term, fitAddon };
		},
		client: {
			sendInput: vi.fn(() => Promise.resolve()),
			onWatchState: vi.fn(() => () => {}),
			getWatchState: vi.fn(() => ({
				then: (onSettled: (seed: null) => void) => onSettled(null),
			})),
		} as unknown as TerminalRegistryDeps["client"],
		document,
		frames: makeManualFrames(),
		log: vi.fn(),
		publishE2eSeam: true,
	});
}

beforeAll(() => {
	installXtermJsdomPolyfills();
});

afterEach(async () => {
	vi.unstubAllGlobals();
	for (const term of createdTerms.splice(0)) await disposeAfterRender(term);
	for (const host of document.querySelectorAll(`[${PARKING_HOST_ATTR}]`)) {
		host.remove();
	}
	delete win.__phingooE2eTerminalDebug;
	delete win.__phingooTerminalRegistry;
	delete win.__phingooPtyResizeCounts;
});

describe("e2e seam: logicalLines", () => {
	it("joins soft-wrapped rows and drops trailing empty lines", async () => {
		win.__phingooE2eTerminalDebug = true;
		const registry = makeRegistry();
		registry.start();
		registry.write("s1", "abcdefghijklmno\r\nxyz");
		await registry.flush("s1");
		const seam = win.__phingooTerminalRegistry as Seam;
		expect(seam.logicalLines("s1")).toEqual(["abcdefghijklmno", "xyz"]);
	});

	it("is absent without the debug flag", () => {
		const registry = makeRegistry();
		registry.start();
		registry.write("s1", "x");
		expect(win.__phingooTerminalRegistry).toBeUndefined();
	});
});

describe("e2e seam: PTY resize counts", () => {
	const stubResize = () => {
		const resize = vi.fn(() => Promise.resolve());
		vi.stubGlobal("phingoo", { terminals: { resize } });
		return resize;
	};

	it("counts each resize per session when the debug flag is set", async () => {
		win.__phingooE2eTerminalDebug = true;
		const resize = stubResize();
		await terminals.resize("a", 80, 24);
		await terminals.resize("a", 81, 24);
		await terminals.resize("b", 80, 24);
		expect(win.__phingooPtyResizeCounts).toEqual({ a: 2, b: 1 });
		expect(resize).toHaveBeenCalledTimes(3);
	});

	it("records nothing without the debug flag", async () => {
		stubResize();
		await terminals.resize("a", 80, 24);
		expect(win.__phingooPtyResizeCounts).toBeUndefined();
	});
});
