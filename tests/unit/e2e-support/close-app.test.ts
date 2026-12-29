import { spawn } from "node:child_process";
import { once } from "node:events";
import type { ElectronApplication } from "@playwright/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeApp } from "../../e2e/fixtures/close-app";

const STAYS = "setInterval(() => {}, 1000);";
/** Starts a helper on its own output, as Electron does, and names it. */
const APP = `
	const { spawn } = require("node:child_process");
	const helper = spawn(process.execPath, ["-e", ${JSON.stringify(STAYS)}], {
		stdio: "inherit",
	});
	console.log(helper.pid);
	process.on("SIGUSR2", () => process.exit(0));
	${STAYS}
`;

const started: number[] = [];

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

/** An app with one helper, whose `close` never settles. */
async function stuckApp() {
	const main = spawn(process.execPath, ["-e", APP], {
		stdio: ["ignore", "pipe", "inherit"],
	});
	const [line] = (await once(main.stdout!, "data")) as [Buffer];
	const helper = Number(String(line));
	started.push(main.pid!, helper);
	const app = {
		process: () => main,
		close: () => new Promise<void>(() => {}),
	} as unknown as ElectronApplication;
	return { app, main, helper, closed: once(main, "close") };
}

async function closeWithoutWaiting(
	app: ElectronApplication,
	meanwhile?: () => Promise<unknown>,
) {
	vi.useFakeTimers({ toFake: ["setTimeout"] });
	const closing = closeApp(app);
	await meanwhile?.();
	await vi.advanceTimersByTimeAsync(5_000);
	await vi.advanceTimersByTimeAsync(500);
	await closing;
	vi.useRealTimers();
}

afterEach(() => {
	vi.useRealTimers();
	for (const pid of started.splice(0)) {
		if (alive(pid)) process.kill(pid, "SIGKILL");
	}
});

describe("closeApp on an app that does not close", () => {
	// A test worker ends only when the output of every app it started is closed,
	// and a helper holds that output open.
	it("ends the app's helpers with it", async () => {
		const { app, helper, closed } = await stuckApp();

		await closeWithoutWaiting(app);

		await closed;
		await vi.waitFor(() => expect(alive(helper)).toBe(false));
	});

	it("ends the helpers an app left behind when it exited", async () => {
		const { app, main, helper, closed } = await stuckApp();

		await closeWithoutWaiting(app, () => {
			main.kill("SIGUSR2");
			return once(main, "exit");
		});

		await closed;
		await vi.waitFor(() => expect(alive(helper)).toBe(false));
	});
});
