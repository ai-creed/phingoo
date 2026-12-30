// @vitest-environment node
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CaptureStore } from "../../../../services/attention/shadow/capture-store";
import {
	AttentionEvaluation,
	disposeOnQuit,
	noteRegistrations,
	reportObserver,
	startAttentionShadow,
} from "../../../../services/attention/shadow/start-shadow";

const ON = { PHINGOO_ATTENTION_EVAL: "1" };
const STALE = "events-2020-01-01.1.jsonl";
const RECORD = '{"type":"dropped","ts":1577836800000,"count":1}\n';

const stops: Array<() => void> = [];
afterEach(() => {
	for (const stop of stops.splice(0)) stop();
	vi.restoreAllMocks();
});

function start(
	env: Record<string, string>,
	o: { isPackaged?: boolean; dir?: string } = {},
) {
	const root = mkdtempSync(join(tmpdir(), "st-"));
	const dir = o.dir ?? join(root, "c");
	const shadow = startAttentionShadow({
		env,
		isPackaged: o.isPackaged ?? false,
		defaultDir: dir,
		home: root,
	});
	if (shadow) stops.push(() => shadow.dispose());
	return { shadow, dir };
}

function leftover(text = RECORD): string {
	const dir = join(mkdtempSync(join(tmpdir(), "st-")), "c");
	mkdirSync(dir);
	writeFileSync(join(dir, STALE), text);
	return dir;
}

const registration = {
	worktreeId: "wt-1",
	terminalSessionId: "term-1",
	provider: "claude",
	resumeCommand: "claude --resume x",
	reportedAt: 1234,
};

describe("startAttentionShadow", () => {
	it.each([
		["the variable is not set", {}, false],
		["the build is packaged", ON, true],
	])(
		"builds no store, folder, timer or observer when %s",
		(_, env, packaged) => {
			const open = vi.spyOn(CaptureStore, "open");
			const timers = vi.spyOn(globalThis, "setInterval");
			const { shadow, dir } = start(env, { isPackaged: packaged });
			expect(shadow).toBeUndefined();
			expect(open).not.toHaveBeenCalled();
			expect(timers).not.toHaveBeenCalled();
			expect(existsSync(dir)).toBe(false);
			expect(reportObserver(shadow)).toBeUndefined();
			const bridge = { report: vi.fn() };
			expect(noteRegistrations(bridge, shadow)).toBe(bridge);
			const app = { on: vi.fn() };
			disposeOnQuit(app, shadow);
			expect(app.on).not.toHaveBeenCalled();
		},
	);

	it("removes what an earlier run left when capture is off", async () => {
		const dir = leftover();
		start({}, { dir });
		await vi.waitFor(() => expect(readdirSync(dir)).toEqual([]));
	});

	it("removes nobody else's file when only the folder is named", async () => {
		const strange = leftover("not a capture\n");
		const dir = leftover();
		for (const named of [strange, dir]) {
			start({ PHINGOO_ATTENTION_EVAL_DIR: named });
		}
		await vi.waitFor(() => expect(readdirSync(dir)).toEqual([]));
		expect(readdirSync(strange)).toEqual([STALE]);
	});

	it("builds a service over a store when opted in", () => {
		const { shadow, dir } = start(ON);
		expect(shadow).toBeDefined();
		expect(readdirSync(dir)).toEqual(["writer.lock"]);
	});

	it("gives nothing, and still expires, when the folder has a writer", async () => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const first = start(ON);
		writeFileSync(join(first.dir, STALE), RECORD);
		const second = start(ON, { dir: first.dir });
		expect(second.shadow).toBeUndefined();
		await vi.waitFor(() =>
			expect(existsSync(join(first.dir, STALE))).toBe(false),
		);
	});

	it("never throws", () => {
		const env = new Proxy(
			{},
			{
				get: () => {
					throw new Error("no environment");
				},
			},
		);
		expect(() => start(env)).not.toThrow();
	});
});

describe("AttentionEvaluation", () => {
	it("starts only by permission in a packaged app and can immediately reopen the store", async () => {
		const home = mkdtempSync(join(tmpdir(), "ev-"));
		const defaultDir = join(home, "attention-eval");
		const evaluation = new AttentionEvaluation({
			env: ON,
			isPackaged: true,
			home,
			defaultDir,
		});
		stops.push(() => evaluation.dispose());
		await evaluation.setEnabled(undefined);
		expect(evaluation.current).toBeUndefined();
		expect(existsSync(defaultDir)).toBe(false);
		await evaluation.setEnabled(true);
		const first = evaluation.current;
		expect(first).toBeDefined();
		expect(existsSync(join(defaultDir, "writer.lock"))).toBe(true);
		await evaluation.setEnabled(false);
		expect(evaluation.current).toBeUndefined();
		await evaluation.setEnabled(true);
		expect(evaluation.current).toBeDefined();
		expect(evaluation.current).not.toBe(first);
		// An opt-out wins even if reopening is waiting for an earlier writer.
		const stopping = evaluation.setEnabled(false);
		const reopening = evaluation.setEnabled(true);
		await evaluation.setEnabled(false);
		await Promise.all([stopping, reopening]);
		expect(evaluation.current).toBeUndefined();
	});
});

describe("noteRegistrations", () => {
	function wrapped(sent: Promise<void>) {
		const taken = vi.fn();
		const registrationSent = vi.fn(() => taken);
		const bridge = { report: vi.fn(() => sent) };
		return {
			taken,
			registrationSent,
			bridge,
			observed: noteRegistrations(bridge, { registrationSent } as never),
		};
	}

	it("tells of a registration as it is sent, and again once the app has taken it", async () => {
		let accept!: () => void;
		const sent = new Promise<void>((resolve) => {
			accept = resolve;
		});
		const { observed, bridge, registrationSent, taken } = wrapped(sent);
		const result = observed.report(registration);
		expect(result).toBe(sent);
		expect(bridge.report).toHaveBeenCalledWith(registration);
		expect(registrationSent.mock.calls).toEqual([
			[
				{
					worktreeId: "wt-1",
					terminalSessionId: "term-1",
					provider: "claude",
					resumeCommand: "claude --resume x",
				},
			],
		]);
		expect(registrationSent.mock.invocationCallOrder[0]).toBeLessThan(
			bridge.report.mock.invocationCallOrder[0],
		);
		await Promise.resolve();
		expect(taken).not.toHaveBeenCalled();
		accept();
		await result;
		expect(taken).toHaveBeenCalledTimes(1);
	});

	it("forwards nothing the app refused, and keeps the refusal", async () => {
		const refusal = new Error("renderer not ready");
		const { observed, taken } = wrapped(Promise.reject(refusal));
		await expect(observed.report(registration)).rejects.toBe(refusal);
		expect(taken).not.toHaveBeenCalled();
	});

	it("keeps a throwing shadow from the caller", async () => {
		const { observed, taken } = wrapped(Promise.resolve());
		taken.mockImplementation(() => {
			throw new Error("boom");
		});
		await expect(observed.report(registration)).resolves.toBeUndefined();
	});
});

describe("reportObserver and disposeOnQuit", () => {
	it("hands events to the shadow", () => {
		const noteReportedEvent = vi.fn();
		const event = { type: "lifecycle" as const };
		reportObserver({ noteReportedEvent } as never)?.(event);
		expect(noteReportedEvent).toHaveBeenCalledWith(event);
	});

	it("disposes when the app will quit, not before", () => {
		const dispose = vi.fn();
		const app = { on: vi.fn() };
		disposeOnQuit(app, { dispose } as never);
		expect(app.on.mock.calls.map(([event]) => event)).toEqual(["will-quit"]);
		expect(dispose).not.toHaveBeenCalled();
		app.on.mock.calls[0]?.[1]();
		expect(dispose).toHaveBeenCalledTimes(1);
	});
});
