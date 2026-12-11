import { beforeEach, describe, expect, it, vi } from "vitest";
import { XbpHostService } from "../../../services/xbp/xbp-host-service.js";
import { createXbpBridgeController } from "../../../electron/main/xbp-boot";

vi.mock("../../../services/xbp/xbp-host-service.js", () => ({
	XbpHostService: vi.fn(),
}));

const MockXbpHostService = vi.mocked(XbpHostService);
type Options = ConstructorParameters<typeof XbpHostService>[0];

beforeEach(() => {
	MockXbpHostService.mockReset();
});

type Deferred = {
	promise: Promise<void>;
	resolve: () => void;
	reject: (err: unknown) => void;
};

function deferred(): Deferred {
	let resolve!: () => void;
	let reject!: (err: unknown) => void;
	const promise = new Promise<void>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

/** A fake whose enabled flag follows setEnabled the way the real service does. */
function controllerService() {
	const state = { enabled: false };
	const service = {
		getStatus: vi.fn(() => ({ enabled: state.enabled })),
		setEnabled: vi.fn(async (value: boolean) => {
			state.enabled = value;
		}),
		closeResidualListener: vi.fn(async () => true),
		applyRelayBaseUrl: vi.fn(),
		stop: vi.fn(async () => {
			state.enabled = false;
		}),
	};
	return { state, service };
}

function setup(initial: { enabled: boolean; relayBaseUrl: string }) {
	const saved = { ...initial };
	const { state, service } = controllerService();
	const createService = vi.fn(
		(_options: Options) => service as unknown as XbpHostService,
	);
	const onError = vi.fn();
	const controller = createXbpBridgeController({
		options: { dir: "/tmp/xbp" } as unknown as Omit<
			Options,
			"initialRelayBaseUrl"
		>,
		getSaved: () => ({ ...saved }),
		onError,
		createService,
	});
	return { saved, state, service, createService, onError, controller };
}

const flushMacrotask = () => new Promise<void>((r) => setTimeout(r, 0));

describe("createXbpBridgeController", () => {
	it("saved off at launch: reconcile() constructs nothing", async () => {
		const { controller, createService } = setup({
			enabled: false,
			relayBaseUrl: "a",
		});
		await controller.reconcile();
		expect(createService).not.toHaveBeenCalled();
		expect(controller.getService()).toBeNull();
	});

	it("saved on: constructs once with initialRelayBaseUrl from getSaved() and awaits setEnabled(true)", async () => {
		const { controller, createService, service } = setup({
			enabled: true,
			relayBaseUrl: "https://relay.test",
		});
		const gate = deferred();
		service.setEnabled.mockImplementationOnce(() => gate.promise);
		let settled = false;
		const pending = controller.reconcile().then(() => {
			settled = true;
		});
		await flushMacrotask();
		expect(settled).toBe(false);
		gate.resolve();
		await pending;
		expect(createService).toHaveBeenCalledTimes(1);
		expect(createService).toHaveBeenCalledWith({
			dir: "/tmp/xbp",
			initialRelayBaseUrl: "https://relay.test",
		});
		expect(service.setEnabled).toHaveBeenCalledWith(true);
		expect(controller.getService()).toBe(service);
	});

	it("off then on reuses the same service object and applies the saved relay URL before starting", async () => {
		const { controller, createService, service, saved } = setup({
			enabled: true,
			relayBaseUrl: "a",
		});
		await controller.reconcile();
		saved.enabled = false;
		await controller.reconcile();
		saved.enabled = true;
		saved.relayBaseUrl = "b";
		service.setEnabled.mockClear();
		await controller.reconcile();
		expect(createService).toHaveBeenCalledTimes(1);
		expect(service.applyRelayBaseUrl).toHaveBeenCalledWith("b");
		expect(service.setEnabled).toHaveBeenCalledWith(true);
		expect(service.applyRelayBaseUrl.mock.invocationCallOrder[0]).toBeLessThan(
			service.setEnabled.mock.invocationCallOrder[0],
		);
	});

	it("a start failure calls onError('start'), resolves, and is not retried by a later reconcile() for the same saved value", async () => {
		const { controller, service, state, onError } = setup({
			enabled: true,
			relayBaseUrl: "a",
		});
		const boom = new Error("bind failed");
		service.setEnabled.mockImplementationOnce(async () => {
			state.enabled = true;
			throw boom;
		});
		await expect(controller.reconcile()).resolves.toBeUndefined();
		expect(onError).toHaveBeenCalledWith("start", boom);
		await controller.reconcile();
		expect(service.setEnabled).toHaveBeenCalledTimes(1);
	});

	it("last saved value wins: enable held open, saved flips to off, reconcile() again → setEnabled(true) then setEnabled(false); both callers resolve only after the stop", async () => {
		const { controller, service, saved, state } = setup({
			enabled: true,
			relayBaseUrl: "a",
		});
		const gate = deferred();
		service.setEnabled.mockImplementationOnce(async () => {
			await gate.promise;
			state.enabled = true;
		});
		const order: string[] = [];
		const first = controller.reconcile().then(() => order.push("first"));
		await flushMacrotask();
		saved.enabled = false;
		const second = controller.reconcile().then(() => order.push("second"));
		await flushMacrotask();
		expect(order).toEqual([]);
		gate.resolve();
		await Promise.all([first, second]);
		expect(service.setEnabled.mock.calls).toEqual([[true], [false]]);
		expect(state.enabled).toBe(false);
	});

	it.each([0, 1, 2, 3, 4, 5])(
		"a reconcile() issued %i microtasks after the last pass resolved still gets its own pass",
		async (depth) => {
			const { controller, service, saved, state } = setup({
				enabled: true,
				relayBaseUrl: "a",
			});
			let second: Promise<void> | null = null;
			service.setEnabled.mockImplementationOnce(() => {
				const start = Promise.resolve().then(() => {
					state.enabled = true;
				});
				let chain: Promise<unknown> = start;
				for (let i = 0; i < depth; i += 1) chain = chain.then(() => {});
				void chain.then(() => {
					saved.enabled = false;
					second = controller.reconcile();
				});
				return start;
			});
			await controller.reconcile();
			await vi.waitFor(() => expect(second).not.toBeNull());
			await second;
			expect(service.setEnabled.mock.calls).toEqual([[true], [false]]);
			expect(state.enabled).toBe(false);
		},
	);

	it("a pass repeats nothing when the bridge already matches (setEnabled not called)", async () => {
		const off = setup({ enabled: false, relayBaseUrl: "a" });
		await off.controller.reconcile();
		expect(off.service.setEnabled).not.toHaveBeenCalled();

		const on = setup({ enabled: true, relayBaseUrl: "a" });
		await on.controller.reconcile();
		on.service.setEnabled.mockClear();
		await on.controller.reconcile();
		expect(on.service.setEnabled).not.toHaveBeenCalled();
	});

	it("persistently failing stop: setEnabled(false) once, closeResidualListener() once, onError('stop'), resolves; a later reconcile() with saved on runs setEnabled(true); a later one with saved off settles too", async () => {
		const { controller, service, saved, state, onError } = setup({
			enabled: true,
			relayBaseUrl: "a",
		});
		await controller.reconcile();
		const closeError = new Error("close failed");
		service.setEnabled.mockImplementationOnce(async () => {
			state.enabled = false;
			throw closeError;
		});
		service.closeResidualListener.mockResolvedValueOnce(false);
		saved.enabled = false;
		service.setEnabled.mockClear();
		await expect(controller.reconcile()).resolves.toBeUndefined();
		await vi.waitFor(() =>
			expect(onError).toHaveBeenCalledWith("stop", closeError),
		);
		await flushMacrotask();
		expect(service.setEnabled).toHaveBeenCalledTimes(1);
		expect(service.setEnabled).toHaveBeenCalledWith(false);
		expect(service.closeResidualListener).toHaveBeenCalledTimes(1);

		saved.enabled = true;
		await expect(controller.reconcile()).resolves.toBeUndefined();
		expect(service.setEnabled).toHaveBeenLastCalledWith(true);

		saved.enabled = false;
		await expect(controller.reconcile()).resolves.toBeUndefined();
		expect(state.enabled).toBe(false);
	});

	it("applyRelayBaseUrl before any service exists does nothing and constructs nothing", () => {
		const { controller, createService } = setup({
			enabled: false,
			relayBaseUrl: "a",
		});
		expect(() => controller.applyRelayBaseUrl("https://x.test")).not.toThrow();
		expect(createService).not.toHaveBeenCalled();
	});

	it("applyRelayBaseUrl forwards to an existing service", async () => {
		const { controller, service } = setup({ enabled: true, relayBaseUrl: "a" });
		await controller.reconcile();
		controller.applyRelayBaseUrl("https://x.test");
		expect(service.applyRelayBaseUrl).toHaveBeenCalledWith("https://x.test");
	});

	it("stop() during an in-flight start does not throw, does not construct, and leaves the service stopped", async () => {
		const { controller, createService, service, state } = setup({
			enabled: true,
			relayBaseUrl: "a",
		});
		const gate = deferred();
		service.setEnabled.mockImplementationOnce(async () => {
			await gate.promise;
			state.enabled = true;
		});
		const reconciling = controller.reconcile();
		await flushMacrotask();
		expect(createService).toHaveBeenCalledTimes(1);
		const stopping = controller.stop();
		await flushMacrotask();
		expect(service.stop).not.toHaveBeenCalled();
		gate.resolve();
		await expect(stopping).resolves.toBeUndefined();
		await reconciling;
		expect(createService).toHaveBeenCalledTimes(1);
		expect(service.stop).toHaveBeenCalledTimes(1);
		expect(state.enabled).toBe(false);
	});

	it("stop() with no service neither constructs nor rejects, and later reconcile() does nothing", async () => {
		const { controller, createService } = setup({
			enabled: true,
			relayBaseUrl: "a",
		});
		await expect(controller.stop()).resolves.toBeUndefined();
		await controller.reconcile();
		expect(createService).not.toHaveBeenCalled();
	});

	it("without a createService seam, constructs XbpHostService with the options and the saved relay URL", async () => {
		const { service } = controllerService();
		MockXbpHostService.mockImplementation(function () {
			return service as unknown as XbpHostService;
		});
		const controller = createXbpBridgeController({
			options: { dir: "/tmp/xbp" } as unknown as Omit<
				Options,
				"initialRelayBaseUrl"
			>,
			getSaved: () => ({ enabled: true, relayBaseUrl: "https://relay.test" }),
		});
		await controller.reconcile();
		expect(MockXbpHostService).toHaveBeenCalledTimes(1);
		expect(MockXbpHostService).toHaveBeenCalledWith({
			dir: "/tmp/xbp",
			initialRelayBaseUrl: "https://relay.test",
		});
		expect(controller.getService()).toBe(service);
	});

	it("getSaved() throwing: reconcile() resolves, reports the error, and a later reconcile() still runs a pass", async () => {
		const { service } = controllerService();
		const onError = vi.fn();
		const boom = new Error("settings not loaded");
		const getSaved = vi
			.fn(() => ({ enabled: true, relayBaseUrl: "a" }))
			.mockImplementationOnce(() => {
				throw boom;
			});
		const controller = createXbpBridgeController({
			options: {} as Omit<Options, "initialRelayBaseUrl">,
			getSaved,
			onError,
			createService: () => service as unknown as XbpHostService,
		});
		await expect(controller.reconcile()).resolves.toBeUndefined();
		expect(onError).toHaveBeenCalledWith("reconcile", boom);
		expect(service.setEnabled).not.toHaveBeenCalled();
		await expect(controller.reconcile()).resolves.toBeUndefined();
		expect(getSaved).toHaveBeenCalledTimes(2);
		expect(service.setEnabled).toHaveBeenCalledWith(true);
	});

	it("getStatus() throwing on the stop path: reconcile() resolves and reports the error", async () => {
		const { controller, service, saved, onError } = setup({
			enabled: true,
			relayBaseUrl: "a",
		});
		await controller.reconcile();
		const boom = new Error("status failed");
		service.getStatus.mockImplementationOnce(() => {
			throw boom;
		});
		saved.enabled = false;
		await expect(controller.reconcile()).resolves.toBeUndefined();
		expect(onError).toHaveBeenCalledWith("stop", boom);
	});

	it("onError throwing on a failed stop: reconcile() resolves and the leftover-listener close is still attempted", async () => {
		const { controller, service, saved, state, onError } = setup({
			enabled: true,
			relayBaseUrl: "a",
		});
		await controller.reconcile();
		onError.mockImplementation(() => {
			throw new Error("logger broke");
		});
		service.setEnabled.mockImplementationOnce(async () => {
			state.enabled = false;
			throw new Error("close failed");
		});
		service.closeResidualListener.mockResolvedValueOnce(false);
		saved.enabled = false;
		await expect(controller.reconcile()).resolves.toBeUndefined();
		expect(onError).toHaveBeenCalledWith("stop", expect.any(Error));
		expect(service.closeResidualListener).toHaveBeenCalledTimes(1);
	});

	it("onError throwing on a failed start: reconcile() resolves", async () => {
		const { controller, service, onError } = setup({
			enabled: true,
			relayBaseUrl: "a",
		});
		onError.mockImplementation(() => {
			throw new Error("logger broke");
		});
		service.setEnabled.mockRejectedValueOnce(new Error("bind failed"));
		await expect(controller.reconcile()).resolves.toBeUndefined();
		expect(onError).toHaveBeenCalledWith("start", expect.any(Error));
	});

	it("stop(): a throwing service.stop() and a throwing onError still resolve", async () => {
		const { controller, service, onError } = setup({
			enabled: true,
			relayBaseUrl: "a",
		});
		await controller.reconcile();
		const boom = new Error("stop failed");
		service.stop.mockRejectedValueOnce(boom);
		onError.mockImplementation(() => {
			throw new Error("logger broke");
		});
		await expect(controller.stop()).resolves.toBeUndefined();
		expect(onError).toHaveBeenCalledWith("stop", boom);
	});
});
