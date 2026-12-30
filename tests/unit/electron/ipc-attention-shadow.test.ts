// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { handlers, listeners, spawnMock } = vi.hoisted(() => ({
	handlers: new Map<string, (event: unknown, payload: unknown) => unknown>(),
	listeners: new Map<string, (event: unknown, payload: unknown) => unknown>(),
	spawnMock: vi.fn(),
}));

vi.mock("electron", () => ({
	app: {
		getPath: vi.fn(() => "/tmp/test-home"),
		getAppPath: vi.fn(() => "/tmp/app-resources"),
	},
	dialog: { showOpenDialog: vi.fn() },
	ipcMain: {
		handle: (channel: string, handler: never) => handlers.set(channel, handler),
		on: (channel: string, listener: never) => listeners.set(channel, listener),
		removeHandler: (channel: string) => handlers.delete(channel),
	},
	BrowserWindow: { getAllWindows: () => [] },
}));

vi.mock("node-pty", () => ({ default: { spawn: spawnMock } }));

import { registerIpcHandlers } from "../../../electron/main/ipc.js";
import {
	reportObserver,
	startAttentionShadow,
} from "../../../services/attention/shadow/start-shadow.js";
import { AgentAttentionLogger } from "../../../services/diagnostics/agent-attention-logger.js";
import { PtyInspectService } from "../../../services/pty-inspect/pty-inspect-service.js";
import { AgentPtyUpsertSchema } from "../../../shared/contracts/commands.js";
import { drawing } from "../attention/shadow/shadow-harness.js";
import { WORKING } from "../attention/tracker-harness.js";

type Shadow = NonNullable<
	Parameters<typeof registerIpcHandlers>[1]["attentionShadow"]
>["current"];

const ROOT = mkdtempSync(join(tmpdir(), "ips-"));
const LINE = "claude --resume 11111111-1111-4111-8111-111111111111\r";

beforeEach(() => {
	handlers.clear();
	listeners.clear();
	spawnMock.mockReset();
});

function ptyDouble() {
	const on = {
		data: (_: string) => {},
		exit: (_: { exitCode: number }) => {},
	};
	const pty = {
		write: vi.fn(),
		resize: vi.fn(),
		kill: vi.fn(),
		onData: (handler: typeof on.data) => {
			on.data = handler;
		},
		onExit: (handler: typeof on.exit) => {
			on.exit = handler;
		},
	};
	spawnMock.mockReturnValue(pty);
	return { pty, on };
}

function register(
	shadow: Shadow | undefined,
	o: {
		logger?: AgentAttentionLogger;
		ptyInspect?: PtyInspectService;
	} = {},
) {
	const send = vi.fn();
	const ptyInspect =
		o.ptyInspect ??
		new PtyInspectService({
			logsDir: mkdtempSync(join(ROOT, "i-")),
			resolveWorktree: async () => ({ workspaceId: "ws", cwd: ROOT }),
		});
	const { dispose, terminalService } = registerIpcHandlers(
		{
			id: 1,
			isDestroyed: () => false,
			webContents: { isDestroyed: () => false, send },
		} as never,
		{
			workspacePersistence: {} as never,
			settingsService: {} as never,
			workspaceRegistry: { get: vi.fn() } as never,
			worktreeService: {} as never,
			agentAttentionLogger: o.logger,
			review: {
				service: { onChange: () => () => {} },
				mcpStatus: { port: null, bindError: null, getUrl: () => null },
				worktreePathResolver: {},
			} as never,
			getCortexEnabled: () => false,
			resolveCortexBinary: async () => null,
			ptyInspect,
			attentionShadow: { current: shadow, setEnabled: vi.fn() },
		},
	);
	const invoke = async (channel: string, payload: unknown) =>
		handlers.get(channel)?.({}, payload);
	return { send, ptyInspect, dispose, terminalService, invoke };
}

const create = { workspaceId: "ws", worktreeId: "wt", cwd: ROOT };

function upsert(terminalSessionId: string) {
	return {
		worktreeId: "wt",
		agentId: "agent",
		terminalSessionId,
		provider: "claude",
		label: "Claude",
		live: true,
		agentDetected: true,
	};
}

function captured(dir: string): Array<Record<string, unknown>> {
	return readdirSync(dir)
		.filter((name) => name.startsWith("events-"))
		.flatMap((name) => readFileSync(join(dir, name), "utf8").split("\n"))
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Record<string, unknown>);
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** One terminal's whole life; everything the renderer and the phone get. */
async function session(
	shadow: Shadow | undefined,
	logger?: AgentAttentionLogger,
) {
	const { on, pty } = ptyDouble();
	const h = register(shadow, { logger });
	const returned: unknown[] = [];
	// Recorded among the messages, so one that comes late lands after a marker.
	let steps = 0;
	const mark = () => h.send("step", (steps += 1));
	const call = async (channel: string, payload: unknown) => {
		returned.push(
			await h
				.invoke(channel, payload)
				.catch((e: Error) => ({ rejected: e.message })),
		);
		mark();
	};
	await call("terminals:create", create);
	const { id } = returned[0] as { id: string };
	const emit = async (data: string) => {
		on.data(data);
		// Just past the output batch of 16 ms. Timers fire in the order they
		// are due, so this holds on a slow machine too.
		await pause(17);
		mark();
		await pause(33);
	};

	await emit("$ ");
	await call("terminals:sendInput", { sessionId: id, data: LINE });
	await call("terminals:sendInput", { sessionId: "gone", data: LINE });
	await call("agentPtys:upsert", upsert(id));
	await call("agentPtys:upsert", { worktreeId: 1 });
	const { cols, rows } = WORKING.claude;
	await call("terminals:resize", { sessionId: id, cols, rows });
	await emit(drawing(WORKING.claude));
	await pause(400);
	listeners.get("diagnostics:attention-event")?.(
		{},
		{
			type: "resolution",
			ts: 5,
			worktreeId: "wt",
			processId: null,
			provider: "claude",
			before: null,
			after: { state: "active", source: "session" },
		},
	);
	const listed = h.ptyInspect.catalog.listPtys("wt");
	mark();
	on.exit({ exitCode: 0 });
	mark();
	await pause(100);
	await call("terminals:list", { workspaceId: "ws" });
	const after = h.ptyInspect.catalog.listPtys("wt");
	h.dispose();

	const stable = (value: unknown) =>
		JSON.parse(JSON.stringify(value ?? null).replaceAll(id, "T1")) as unknown;
	return {
		sent: stable(h.send.mock.calls) as unknown[],
		returned: stable(returned),
		typed: pty.write.mock.calls,
		listed: [listed, after].map((l) =>
			l.map(({ agentId, live, cols }) => ({ agentId, live, cols })),
		),
	};
}

describe("IPC with the attention shadow", () => {
	it("renderer messages are identical with the shadow on or off", async () => {
		const off = await session(undefined);
		// Each output is out before its step's marker, or a delay could hide.
		const sent = off.sent as [string, unknown][];
		const channels = sent.map(([channel]) => channel);
		expect(channels[channels.indexOf("terminal/output") + 1]).toBe("step");

		const dir = join(ROOT, "capture");
		const shadow = startAttentionShadow({
			env: { PHINGOO_ATTENTION_EVAL: "1" },
			isPackaged: false,
			defaultDir: dir,
			home: mkdtempSync(join(ROOT, "h-")),
		});
		expect(shadow).toBeDefined();
		const logger = new AgentAttentionLogger({
			logsDir: join(ROOT, "logs"),
			mode: "off",
			observer: reportObserver(shadow),
		});
		try {
			expect(await session(shadow, logger)).toEqual(off);
			await vi.waitFor(() => {
				const records = captured(dir);
				expect(records).toContainEqual(
					expect.objectContaining({ type: "candidate", state: "working" }),
				);
				expect(records).toContainEqual(
					expect.objectContaining({ type: "shown", state: "active" }),
				);
				expect(records).toContainEqual(
					expect.objectContaining({ type: "snapshot" }),
				);
			});
		} finally {
			shadow?.dispose();
		}
	});

	const fake = () => ({
		attachTerminals: vi.fn(),
		noteTerminalCreated: vi.fn(),
		noteActivity: vi.fn(),
		noteTerminalExit: vi.fn(),
		noteAgent: vi.fn(),
		noteInput: vi.fn(),
	});

	it("tells the shadow of each terminal, in an order it can use", async () => {
		const { on, pty } = ptyDouble();
		const shadow = fake();
		const h = register(shadow);
		const catalogExit = vi.spyOn(h.ptyInspect.catalog, "handleTerminalExit");
		const catalogUpsert = vi.spyOn(h.ptyInspect.catalog, "upsert");
		expect(shadow.attachTerminals).toHaveBeenCalledWith(h.terminalService);

		const { id } = (await h.invoke("terminals:create", create)) as {
			id: string;
		};
		expect(shadow.noteTerminalCreated).toHaveBeenCalledWith(id);
		on.data("x");
		expect(shadow.noteActivity).toHaveBeenCalledWith(id);

		await h.invoke("terminals:sendInput", { sessionId: id, data: LINE });
		expect(shadow.noteInput).toHaveBeenCalledWith(id, LINE);
		expect(shadow.noteInput).toHaveBeenCalledBefore(pty.write);

		await h.invoke("agentPtys:upsert", {
			...upsert(id),
			transcriptPath: "/x",
		});
		expect(shadow.noteAgent.mock.calls).toEqual([[upsert(id)]]);
		expect(catalogUpsert).toHaveBeenCalledBefore(shadow.noteAgent);

		on.exit({ exitCode: 0 });
		expect(shadow.noteTerminalExit).toHaveBeenCalledWith(id);
		expect(shadow.noteTerminalExit).toHaveBeenCalledBefore(catalogExit);
		h.dispose();
	});

	it("lets no error of the shadow stop anything", async () => {
		const { on, pty } = ptyDouble();
		const shadow = fake();
		for (const method of Object.values(shadow)) {
			method.mockImplementation(() => {
				throw new Error("boom");
			});
		}
		const h = register(shadow);
		const catalogExit = vi.spyOn(h.ptyInspect.catalog, "handleTerminalExit");

		const { id } = (await h.invoke("terminals:create", create)) as {
			id: string;
		};
		on.data("x");
		await h.invoke("terminals:sendInput", { sessionId: id, data: LINE });
		expect(pty.write).toHaveBeenCalledWith(LINE);
		await h.invoke("agentPtys:upsert", upsert(id));
		expect(h.ptyInspect.catalog.listPtys("wt")).toHaveLength(1);
		on.exit({ exitCode: 0 });
		expect(catalogExit).toHaveBeenCalledWith(id);
		expect(h.send).toHaveBeenCalledWith("terminal/exit", {
			sessionId: id,
			exitCode: 0,
		});
		expect(shadow.noteTerminalExit).toHaveBeenCalled();
		h.dispose();
	});

	it("no IPC schema gains a field", () => {
		expect(Object.keys(AgentPtyUpsertSchema.shape).sort()).toEqual([
			"agentDetected",
			"agentId",
			"label",
			"live",
			"provider",
			"terminalSessionId",
			"worktreeId",
		]);
	});
});
