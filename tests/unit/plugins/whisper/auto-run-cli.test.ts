import type { execFile } from "node:child_process";
import { homedir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAutoRunCli } from "../../../../services/plugins/whisper/auto-runs/auto-run-cli";
import { supportsAutoRunFacts } from "../../../../services/plugins/whisper/auto-runs/auto-run-version";
import {
	makeList,
	makeRun,
	makeShow,
	makeTurnPage,
} from "../helpers/make-auto-run-json";

const ID = "ar_20261209170705_e2aee85c";
const CURSOR = "c1.2.x.0123456789ab";

type ExecOptions = {
	cwd: string;
	env: NodeJS.ProcessEnv;
	timeout: number;
	maxBuffer: number;
};
type Outcome = { error?: object; stdout?: string; stderr?: string };

const json = (value: unknown): Outcome => ({ stdout: JSON.stringify(value) });
const exit = (code: number, stderr = ""): Outcome => ({
	error: Object.assign(new Error("Command failed"), { code }),
	stderr,
});
const entry = {
	at: "2026-12-09T19:40:50.000Z",
	actor: "claude",
	kind: "message",
	text: "done",
};

const answer = (argv: string[]): Outcome => {
	if (argv[1] === "list") return json(makeList([makeRun()]));
	if (argv.includes("--turn"))
		return json(makeTurnPage("t-1", [entry], CURSOR));
	return json(makeShow(makeRun()));
};

function setup(respond: (argv: string[]) => Outcome = answer) {
	const calls: { command: string; args: string[]; options: ExecOptions }[] = [];
	const fake = (
		command: string,
		args: string[],
		options: ExecOptions,
		callback: (error: unknown, stdout: string, stderr: string) => void,
	) => {
		calls.push({ command, args, options });
		const { error = null, stdout = "", stderr = "" } = respond(args);
		callback(error, stdout, stderr);
	};
	const audit = { append: vi.fn() };
	const cli = createAutoRunCli({
		getBinary: async () => ({ command: "/bin/whisper", prefixArgs: [] }),
		stateRoot: "/root",
		audit,
		execFileImpl: fake as unknown as typeof execFile,
	});
	return { cli, calls, audit };
}

const readAll = async (cli: ReturnType<typeof setup>["cli"]) => [
	await cli.list(),
	await cli.show(ID),
	await cli.turn(ID, "t-1", null),
];

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("supportsAutoRunFacts", () => {
	it.each([
		["0.24.0", false],
		["0.23.9", false],
		["0.6.0-stub", false],
		["0.24.0-rc.1", false],
		["0.24.0+build.5", false],
		["0.24.1", true],
		["0.25.0-beta.1", true],
		["1.0.0", true],
		["dev", true],
	])("supportsAutoRunFacts(%s) is %s", (version, expected) => {
		expect(supportsAutoRunFacts(version)).toBe(expected);
	});
});

describe("createAutoRunCli", () => {
	it("builds exactly the three argv forms", async () => {
		const { cli, calls } = setup();

		await cli.list();
		await cli.show(ID);
		await cli.turn(ID, "t-1", null);
		await cli.turn(ID, "t-1", CURSOR);

		expect(calls.map((c) => c.args)).toEqual([
			["auto-run", "list", "--json", "--live"],
			["auto-run", "show", ID, "--json"],
			["auto-run", "show", ID, "--turn", "t-1", "--limit", "50", "--json"],
			[
				"auto-run",
				"show",
				ID,
				"--turn",
				"t-1",
				"--before",
				CURSOR,
				"--limit",
				"50",
				"--json",
			],
		]);
		expect(calls[0].command).toBe("/bin/whisper");
		expect(calls[0].options.cwd).toBe(homedir());
		expect(calls[0].options.maxBuffer).toBe(64 * 1024 * 1024);
	});

	it("returns what each command printed", async () => {
		const { cli } = setup();

		expect(await readAll(cli)).toEqual([
			{ ok: true, data: [makeRun()] },
			{ ok: true, data: makeShow(makeRun()) },
			{ ok: true, data: { entries: [entry], nextCursor: CURSOR } },
		]);
	});

	it("sets AI_WHISPER_STATE_ROOT on every command, replacing an inherited value", async () => {
		vi.stubEnv("AI_WHISPER_STATE_ROOT", "/other");
		const { cli, calls } = setup();

		await readAll(cli);

		expect(calls).toHaveLength(3);
		for (const { options } of calls) {
			expect(options.env.AI_WHISPER_STATE_ROOT).toBe("/root");
			expect(options.env.PATH).toBe(process.env.PATH);
		}
	});

	it("a list without filter is too old", async () => {
		const { cli } = setup(() => json({ runs: [] }));

		expect(await cli.list()).toEqual({
			ok: false,
			reason: "too-old",
			message: expect.stringMatching(/newer whisper/),
		});
	});

	it("returns whisper's stderr as the message", async () => {
		const { cli } = setup(() => exit(1, "state.db is 2 GiB or larger\n"));

		for (const read of await readAll(cli)) {
			expect(read).toEqual({
				ok: false,
				reason: "failed",
				message: "state.db is 2 GiB or larger",
			});
		}
	});

	it("names the exit code when whisper says nothing", async () => {
		const { cli } = setup(() => exit(3));

		expect(await cli.list()).toMatchObject({
			message: "whisper exited with code 3",
		});
	});

	it("reports why whisper could not be run", async () => {
		const { cli } = setup(() => ({
			error: Object.assign(new Error("spawn /bin/whisper ENOENT"), {
				code: "ENOENT",
			}),
		}));

		expect(await cli.list()).toMatchObject({
			reason: "failed",
			message: "could not run whisper: spawn /bin/whisper ENOENT",
		});
	});

	it("a missing binary, unparsable output and schemaVersion 2 are failed reads", async () => {
		const audit = { append: vi.fn() };
		const missing = createAutoRunCli({
			getBinary: async () => null,
			stateRoot: "/root",
			audit,
		});
		const garbled = setup(() => ({ stdout: "not json" }));
		const newer = setup(() =>
			json({ ...makeList([makeRun()]), schemaVersion: 2 }),
		);

		expect(await missing.list()).toEqual({
			ok: false,
			reason: "failed",
			message: "whisper binary not found",
		});
		expect(await garbled.cli.list()).toEqual({
			ok: false,
			reason: "failed",
			message: "whisper's output is not JSON",
		});
		expect(await newer.cli.list()).toEqual({
			ok: false,
			reason: "failed",
			message: "whisper printed schemaVersion 2; this app reads version 1",
		});
		expect(audit.append).toHaveBeenCalledTimes(1);
	});

	it.each(["null", "[]", '{"schemaVersion":1,"filter":{},"runs":[]}'])(
		"a list that prints %s is a failed read",
		async (stdout) => {
			const { cli } = setup(() => ({ stdout }));

			expect(await cli.list()).toEqual({
				ok: false,
				reason: "failed",
				message: "whisper's output does not have the expected shape",
			});
		},
	);

	it("never rejects when resolving or launching whisper throws", async () => {
		const audit = { append: vi.fn() };
		const unresolved = createAutoRunCli({
			getBinary: () => Promise.reject(new Error("probe exploded")),
			stateRoot: "/root",
			audit,
		});
		const unlaunched = setup(() => {
			throw new Error("spawn EINVAL");
		});

		expect(await unresolved.list()).toEqual({
			ok: false,
			reason: "failed",
			message: "could not run whisper: probe exploded",
		});
		expect(await unlaunched.cli.show(ID)).toEqual({
			ok: false,
			reason: "failed",
			message: "could not run whisper: spawn EINVAL",
		});
	});

	it("ends a hung read after 30 s as a failed read", async () => {
		const { cli, calls } = setup(() => ({
			error: Object.assign(new Error("Command failed"), {
				killed: true,
				code: null,
				signal: "SIGTERM",
			}),
		}));

		expect(await cli.list()).toEqual({
			ok: false,
			reason: "failed",
			message: "whisper did not answer within 30 s",
		});
		expect(calls[0].options.timeout).toBe(30_000);
	});

	it.each([
		["the whisper it found", { command: "/bin/whisper", prefixArgs: [] }],
		["no whisper", null],
	])(
		"a read no longer wanted after the lookup leaves %s alone and is not audited",
		async (_name, binary) => {
			const execFileImpl = vi.fn();
			const audit = { append: vi.fn() };
			let wanted = true;
			const cli = createAutoRunCli({
				getBinary: async () => {
					wanted = false;
					return binary;
				},
				stateRoot: "/root",
				audit,
				execFileImpl: execFileImpl as unknown as typeof execFile,
			});
			const reads = [
				() => cli.list(() => wanted),
				() => cli.show(ID, () => wanted),
				() => cli.turn(ID, "t-1", null, () => wanted),
			];
			for (const read of reads) {
				wanted = true;
				expect(await read()).toMatchObject({ ok: false, reason: "failed" });
			}
			expect(execFileImpl).not.toHaveBeenCalled();
			expect(audit.append).not.toHaveBeenCalled();
		},
	);

	it("stop ends the command that is running, logs nothing, and lets no other start", async () => {
		const audit = { append: vi.fn() };
		const getBinary = vi.fn(async () => ({
			command: process.execPath,
			prefixArgs: ["-e", "setInterval(() => {}, 1_000)", "--"],
		}));
		const cli = createAutoRunCli({ getBinary, stateRoot: "/root", audit });
		const running = cli.list();
		await new Promise((resolve) => setTimeout(resolve, 50));
		cli.stop();
		expect(await running).toMatchObject({ ok: false });
		expect(await cli.list()).toMatchObject({ ok: false });
		expect(audit.append).not.toHaveBeenCalled();
	});

	it("audits failed reads only", async () => {
		const good = setup();
		const bad = setup(() => exit(1, "boom"));

		await readAll(good.cli);
		await bad.cli.list();

		expect(good.audit.append).not.toHaveBeenCalled();
		expect(bad.audit.append).toHaveBeenCalledTimes(1);
		expect(bad.audit.append).toHaveBeenCalledWith({
			ts: expect.any(Number),
			plugin: "whisper",
			argv: ["auto-run", "list", "--json", "--live"],
			cwd: homedir(),
			exitCode: 1,
			durationMs: expect.any(Number),
			stderrSample: "boom",
		});
	});
});
