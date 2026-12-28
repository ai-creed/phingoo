// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { followWhisperStatus } from "../../../../services/plugins/whisper/auto-runs/whisper-status.js";
import type {
	PluginRuntimeStatus,
	PluginSnapshot,
} from "../../../../shared/models/ecosystem-plugin.js";

const healthy: PluginRuntimeStatus = {
	state: "on-healthy",
	version: "0.25.0",
	limited: false,
};

const snapshot = (
	id: PluginSnapshot["id"],
	status: PluginRuntimeStatus,
): PluginSnapshot => ({ id, enabled: true, installPath: null, status });

function setup() {
	let settle: () => void = () => {};
	const idle = new Promise<void>((resolve) => {
		settle = resolve;
	});
	let current = [snapshot("whisper", healthy)];
	let listener: ((snapshots: PluginSnapshot[]) => void) | undefined;
	const off = vi.fn();
	const registry = {
		idle: () => idle,
		snapshots: () => current,
		onSnapshots: vi.fn((cb: (snapshots: PluginSnapshot[]) => void) => {
			listener = cb;
			return off;
		}),
	};
	const service = { setPluginStatus: vi.fn() };
	const stop = followWhisperStatus(registry, service);
	return {
		registry,
		service,
		off,
		stop,
		settle: async () => {
			settle();
			await idle;
		},
		set: (next: PluginSnapshot[]) => {
			current = next;
		},
		push: (next: PluginSnapshot[]) => listener?.(next),
	};
}

describe("following whisper's plugin status", () => {
	it("says nothing until the registry's first round is over", async () => {
		const t = setup();
		expect(t.service.setPluginStatus).not.toHaveBeenCalled();
		expect(t.registry.onSnapshots).not.toHaveBeenCalled();

		await t.settle();

		expect(t.service.setPluginStatus.mock.calls).toEqual([[healthy]]);
		t.push([snapshot("whisper", { state: "not-installed" })]);
		expect(t.service.setPluginStatus).toHaveBeenLastCalledWith({
			state: "not-installed",
		});
	});

	it("treats a whisper absent from the snapshots as not installed", async () => {
		const t = setup();
		t.set([snapshot("cortex", healthy)]);

		await t.settle();

		expect(t.service.setPluginStatus.mock.calls).toEqual([
			[{ state: "not-installed" }],
		]);
	});

	it("stops listening when disposed, also before the first round is over", async () => {
		const early = setup();
		early.stop();
		await early.settle();
		expect(early.service.setPluginStatus).not.toHaveBeenCalled();
		expect(early.registry.onSnapshots).not.toHaveBeenCalled();

		const late = setup();
		await late.settle();
		late.stop();
		expect(late.off).toHaveBeenCalledOnce();
	});
});
