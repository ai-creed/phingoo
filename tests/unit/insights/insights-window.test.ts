// @vitest-environment node
//
// Detached-window sizing (design spec §2 decision 4, v5 full-size hosts):
// the singleton opens at the MAIN window's current size — so the
// two-monitor cockpit gets an app-width dashboard, not a 1120×720 postage
// stamp — remembers a user resize for reopens within the session, and only
// falls back to 1120×720 when the main window's bounds are unavailable.
// The BrowserWindow is faked per-file (the documented tests/stubs/electron.ts
// override pattern) so we can capture constructor options and replay the
// Electron close → closed event ordering.
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
	type Listener = () => void;
	class FakeBrowserWindow {
		static instances: FakeBrowserWindow[] = [];
		options: { width?: number; height?: number };
		bounds: { x: number; y: number; width: number; height: number };
		focus = vi.fn();
		minimized = false;
		isMinimized = () => this.minimized;
		restore = vi.fn(() => {
			this.minimized = false;
		});
		webContents = {
			id: 42,
			send: vi.fn(),
			listeners: new Map<string, Listener[]>(),
			once(event: string, cb: Listener) {
				const list = this.listeners.get(event) ?? [];
				list.push(cb);
				this.listeners.set(event, list);
			},
			emit(event: string) {
				for (const cb of this.listeners.get(event) ?? []) cb();
			},
		};
		private listeners = new Map<string, Listener[]>();
		private destroyed = false;

		constructor(options: { width?: number; height?: number }) {
			this.options = options;
			this.bounds = {
				x: 0,
				y: 0,
				width: options.width ?? 0,
				height: options.height ?? 0,
			};
			FakeBrowserWindow.instances.push(this);
		}
		on(event: string, cb: Listener): this {
			const list = this.listeners.get(event) ?? [];
			list.push(cb);
			this.listeners.set(event, list);
			return this;
		}
		emit(event: string): void {
			for (const cb of this.listeners.get(event) ?? []) cb();
		}
		isDestroyed(): boolean {
			return this.destroyed;
		}
		getBounds() {
			return { ...this.bounds };
		}
		async loadURL(): Promise<void> {}
		async loadFile(): Promise<void> {}
		// Mirrors Electron's ordering: 'close' fires while the window is still
		// live (bounds readable), 'closed' after destruction.
		close(): void {
			this.emit("close");
			this.destroyed = true;
			this.emit("closed");
		}
	}
	return { FakeBrowserWindow };
});

vi.mock("electron", () => ({ BrowserWindow: h.FakeBrowserWindow }));
vi.mock("../../../electron/main/services/navigation-guard.js", () => ({
	installNavigationGuard: vi.fn(),
}));

import { createInsightsWindowService } from "../../../electron/main/services/insights-window.js";

const FakeWin = h.FakeBrowserWindow;
const lastWin = () => {
	const win = FakeWin.instances.at(-1);
	if (!win) throw new Error("no BrowserWindow was constructed");
	return win;
};

afterEach(() => {
	FakeWin.instances.length = 0;
	vi.clearAllMocks();
});

describe("insights window sizing (spec §2 decision 4, v5)", () => {
	it("first open inherits the main window's size via getDefaultSize", () => {
		const svc = createInsightsWindowService(
			() => {},
			() => ({ width: 2560, height: 1400 }),
		);
		svc.open();
		expect(lastWin().options.width).toBe(2560);
		expect(lastWin().options.height).toBe(1400);
	});

	it("falls back to 1120×720 when getDefaultSize returns null (main window gone)", () => {
		const svc = createInsightsWindowService(
			() => {},
			() => null,
		);
		svc.open();
		expect(lastWin().options.width).toBe(1120);
		expect(lastWin().options.height).toBe(720);
	});

	it("falls back to 1120×720 when no getDefaultSize is provided", () => {
		const svc = createInsightsWindowService(() => {});
		svc.open();
		expect(lastWin().options.width).toBe(1120);
		expect(lastWin().options.height).toBe(720);
	});

	it("reopen uses the remembered user-resized size, not the default", () => {
		const svc = createInsightsWindowService(
			() => {},
			() => ({ width: 2000, height: 1000 }),
		);
		svc.open();
		const first = lastWin();
		expect(first.options.width).toBe(2000);
		// The user resizes, then closes via OS chrome.
		first.bounds = { x: 40, y: 40, width: 1600, height: 900 };
		first.close();
		svc.open();
		const second = lastWin();
		expect(second).not.toBe(first);
		expect(second.options.width).toBe(1600);
		expect(second.options.height).toBe(900);
	});

	it("reattach-close also remembers the size for the next open", () => {
		const svc = createInsightsWindowService(
			() => {},
			() => ({ width: 2000, height: 1000 }),
		);
		svc.open();
		const first = lastWin();
		first.bounds = { x: 0, y: 0, width: 1440, height: 810 };
		svc.close(true); // reattach path calls win.close() internally
		svc.open();
		expect(lastWin().options.width).toBe(1440);
		expect(lastWin().options.height).toBe(810);
	});

	it("open() while a window is live focuses it and constructs nothing", () => {
		const svc = createInsightsWindowService(
			() => {},
			() => ({ width: 2000, height: 1000 }),
		);
		svc.open();
		svc.open();
		expect(FakeWin.instances).toHaveLength(1);
		expect(lastWin().focus).toHaveBeenCalledTimes(1);
	});
});

describe("insights window identity and view focus", () => {
	it("open with a runs view reaches a window that is open, new, or still loading", () => {
		const svc = createInsightsWindowService(() => {});
		const first = { view: "runs", runId: "ar_1" } as const;
		const last = { view: "runs", runId: "ar_2" } as const;

		svc.open(first); // new window
		svc.open("memory"); // still loading
		svc.open(last);
		svc.open(); // a plain open asks for no view
		const { send } = lastWin().webContents;
		expect(send).not.toHaveBeenCalled();
		lastWin().webContents.emit("did-finish-load");
		expect(send.mock.calls).toEqual([["insights:showView", last]]);

		send.mockClear();
		lastWin().focus.mockClear();
		svc.open(first); // open and loaded
		expect(lastWin().focus).toHaveBeenCalledTimes(1);
		expect(send.mock.calls).toEqual([["insights:showView", first]]);
	});

	it("a view asked of a window closed while loading does not follow into the next", () => {
		const svc = createInsightsWindowService(() => {});
		svc.open({ view: "runs", runId: null });
		lastWin().close();
		svc.open();
		lastWin().webContents.emit("did-finish-load");
		expect(lastWin().webContents.send).not.toHaveBeenCalled();
	});

	it("open() restores a minimized window", () => {
		const svc = createInsightsWindowService(() => {});
		svc.open();
		lastWin().minimized = true;
		svc.open();
		expect(lastWin().restore).toHaveBeenCalledTimes(1);
		expect(lastWin().focus).toHaveBeenCalledTimes(1);
	});

	it("webContents() is the live window's, else null", () => {
		const svc = createInsightsWindowService(() => {});
		expect(svc.webContents()).toBeNull();
		svc.open();
		expect(svc.webContents()).toBe(lastWin().webContents);
		lastWin().close();
		expect(svc.webContents()).toBeNull();
	});

	it("open('memory') on a live window focuses and sends insights:showView", () => {
		const svc = createInsightsWindowService(() => {});
		svc.open();
		lastWin().webContents.emit("did-finish-load");
		svc.open("memory");
		expect(lastWin().focus).toHaveBeenCalledTimes(1);
		expect(lastWin().webContents.send).toHaveBeenCalledWith(
			"insights:showView",
			"memory",
		);
	});

	it("open() on a live window sends no view", () => {
		const svc = createInsightsWindowService(() => {});
		svc.open();
		svc.open();
		expect(lastWin().webContents.send).not.toHaveBeenCalled();
	});

	it("open('memory') on a new window sends the view after did-finish-load", () => {
		const svc = createInsightsWindowService(() => {});
		svc.open("memory");
		expect(lastWin().webContents.send).not.toHaveBeenCalled();
		lastWin().webContents.emit("did-finish-load");
		expect(lastWin().webContents.send).toHaveBeenCalledWith(
			"insights:showView",
			"memory",
		);
	});

	it("webContentsId and isOpen reflect the window lifecycle", () => {
		const svc = createInsightsWindowService(() => {});
		expect(svc.webContentsId()).toBeNull();
		expect(svc.isOpen()).toBe(false);
		svc.open();
		expect(svc.webContentsId()).toBe(42);
		expect(svc.isOpen()).toBe(true);
		lastWin().close();
		expect(svc.webContentsId()).toBeNull();
		expect(svc.isOpen()).toBe(false);
	});
});
