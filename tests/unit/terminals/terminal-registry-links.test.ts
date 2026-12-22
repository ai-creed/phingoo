// The harness must load before xterm (it stubs canvas for xterm's module body).
import {
	disposeAfterRender,
	installXtermJsdomPolyfills,
} from "./helpers/xterm-jsdom";
import { Terminal } from "xterm";
import { FitAddon } from "@xterm/addon-fit";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
	createTerminalRegistry,
	PARKING_HOST_ATTR,
	type TerminalRegistryDeps,
} from "../../../src/features/terminals/logic/terminal-registry";
import type { TerminalLinkContext } from "../../../src/features/terminals/logic/terminal-link-provider";
import { makeManualFrames } from "./helpers/manual-frames";

const createdTerms: Terminal[] = [];
const context: TerminalLinkContext = {
	workspaceId: "ws",
	worktreeId: "wt",
	worktreeRoot: "/repo",
	onOpen: vi.fn(),
};

function makeRegistry() {
	const providers: Array<{
		provideLinks: ReturnType<typeof vi.fn>;
		dispose: ReturnType<typeof vi.fn>;
	}> = [];
	const registrations: Array<{ dispose: ReturnType<typeof vi.fn> }> = [];
	const createLinkProvider = vi.fn(() => {
		const provider = { provideLinks: vi.fn(), dispose: vi.fn() };
		providers.push(provider);
		return provider;
	});
	const registry = createTerminalRegistry({
		createTerminal: () => {
			const term = new Terminal({ cols: 10, rows: 5, scrollback: 50 });
			const fitAddon = new FitAddon();
			term.loadAddon(fitAddon);
			const register = term.registerLinkProvider.bind(term);
			vi.spyOn(term, "registerLinkProvider").mockImplementation((provider) => {
				const real = register(provider);
				const registration = {
					dispose: vi.fn(() => real.dispose()),
				};
				registrations.push(registration);
				return registration;
			});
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
		createLinkProvider: createLinkProvider as never,
	});
	registry.start();
	return { registry, createLinkProvider, providers, registrations };
}

function container(): HTMLElement {
	const el = document.createElement("div");
	document.body.appendChild(el);
	return el;
}

beforeAll(() => {
	installXtermJsdomPolyfills();
});

afterEach(async () => {
	for (const term of createdTerms.splice(0)) await disposeAfterRender(term);
	for (const host of document.querySelectorAll(`[${PARKING_HOST_ATTR}]`)) {
		host.remove();
	}
	document.body.replaceChildren();
});

describe("terminal registry links", () => {
	it("attach with links registers one provider for the session's terminal", () => {
		const { registry, createLinkProvider, registrations } = makeRegistry();
		const handle = registry.attach("s1", container(), { links: context });
		expect(createLinkProvider).toHaveBeenCalledExactlyOnceWith(
			handle.term,
			context,
		);
		expect(handle.term.registerLinkProvider).toHaveBeenCalledTimes(1);
		expect(registrations).toHaveLength(1);
	});

	it("attach without links registers none", () => {
		const { registry, createLinkProvider } = makeRegistry();
		const handle = registry.attach("s1", container());
		expect(createLinkProvider).not.toHaveBeenCalled();
		expect(handle.term.registerLinkProvider).not.toHaveBeenCalled();
	});

	it("re-attach disposes the previous provider and registers a new one", () => {
		const { registry, providers, registrations } = makeRegistry();
		registry.attach("s1", container(), { links: context });
		const second = registry.attach("s1", container(), { links: context });
		expect(providers).toHaveLength(2);
		expect(providers[0].dispose).toHaveBeenCalledTimes(1);
		expect(registrations[0].dispose).toHaveBeenCalledTimes(1);
		expect(providers[1].dispose).not.toHaveBeenCalled();
		expect(second.term.registerLinkProvider).toHaveBeenCalledTimes(2);
	});

	it("re-attach without links drops the previous provider and registers none", () => {
		const { registry, providers } = makeRegistry();
		registry.attach("s1", container(), { links: context });
		registry.attach("s1", container());
		expect(providers).toHaveLength(1);
		expect(providers[0].dispose).toHaveBeenCalledTimes(1);
	});

	it("releasing a session disposes its provider", () => {
		const { registry, providers } = makeRegistry();
		const handle = registry.attach("s1", container(), { links: context });
		registry.detach(handle);
		registry.release("s1");
		expect(providers[0].dispose).toHaveBeenCalledTimes(1);
	});
});
