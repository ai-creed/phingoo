import type { ElectronApplication } from "@playwright/test";

/** Calls on `channel` wait in the main process until they are released. */
export async function holdIpc(
	app: ElectronApplication,
	channel: string,
): Promise<{ waiting: () => Promise<number>; release: () => Promise<void> }> {
	const gate = await app.evaluateHandle(({ ipcMain }, held) => {
		const { _invokeHandlers: handlers } = ipcMain as unknown as {
			_invokeHandlers: Map<string, (...args: unknown[]) => unknown>;
		};
		const handler = handlers.get(held)!;
		let release = () => {};
		const released = new Promise<void>((resolve) => (release = resolve));
		const state = { waiting: 0, release };
		handlers.set(held, async (...args) => {
			state.waiting += 1;
			await released;
			state.waiting -= 1;
			return handler(...args);
		});
		return state;
	}, channel);
	return {
		waiting: () => gate.evaluate((state) => state.waiting),
		release: () => gate.evaluate((state) => state.release()),
	};
}
