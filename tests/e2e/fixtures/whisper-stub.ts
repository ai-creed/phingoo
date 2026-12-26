import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { z } from "zod";
import type {
	AutoRunListSchema,
	AutoRunShow,
	AutoRunTurnPageSchema,
} from "../../../shared/models/auto-run";
import {
	makeWhisperFixtureDb,
	type WhisperFixture,
} from "../../unit/plugins/helpers/make-whisper-fixture-db";

/** What the stub answers `auto-run` commands with, read anew on each call. */
export type StubAutoRuns = {
	list?: z.infer<typeof AutoRunListSchema>;
	shows?: Record<string, AutoRunShow>;
	/** Keyed `<turnId>|<cursor or empty>`. */
	turns?: Record<string, z.infer<typeof AutoRunTurnPageSchema>>;
	fail?: { list?: string; show?: string };
	showDelayMs?: number;
};

export type StubAutoRunInvocation = {
	argv: string[];
	stateRoot: string | null;
};

export type WhisperStubEnv = {
	userDataDir: string;
	stateRoot: string;
	stubLogPath: string;
	env: Record<string, string>;
	writeFixture: (fx: WhisperFixture) => void;
	writeAutoRuns: (data: StubAutoRuns, root?: string) => void;
	/** Only the `auto-run` commands the stub has been asked so far. */
	autoRunInvocations: () => StubAutoRunInvocation[];
};

export function setUpWhisperStub(options: {
	enabled: boolean;
	engineVersion?: string;
}): WhisperStubEnv {
	const userDataDir = realpathSync(mkdtempSync(join(tmpdir(), "ofa-plug-ud-")));
	const stateRoot = realpathSync(
		mkdtempSync(join(tmpdir(), "ofa-plug-state-")),
	);
	mkdirSync(join(stateRoot, "sockets"), { recursive: true });
	const stubBinary = resolve("tests/stubs/whisper-stub/whisper");
	const stubLogPath = join(stateRoot, "stub-invocations.jsonl");
	writeFileSync(
		join(userDataDir, "config.toml"),
		`[plugins.whisper]\nenabled = ${options.enabled}\ninstall_path = "${stubBinary}"\n`,
		"utf8",
	);
	return {
		userDataDir,
		stateRoot,
		stubLogPath,
		env: {
			PHINGOO_E2E: "1",
			PHINGOO_USER_DATA_PATH: userDataDir,
			PHINGOO_WHISPER_STATE_ROOT: stateRoot,
			WHISPER_STUB_LOG: stubLogPath,
			WHISPER_STUB_STATE_ROOT: stateRoot,
			...(options.engineVersion
				? { WHISPER_STUB_ENGINE_VERSION: options.engineVersion }
				: {}),
		},
		writeFixture: (fx) => makeWhisperFixtureDb(join(stateRoot, "state.db"), fx),
		writeAutoRuns: (data, root = stateRoot) => {
			// Renamed into place: the app may be reading while a test rewrites.
			const file = join(root, "stub-auto-runs.json");
			writeFileSync(`${file}.next`, JSON.stringify(data), "utf8");
			renameSync(`${file}.next`, file);
		},
		autoRunInvocations: () => {
			if (!existsSync(stubLogPath)) return [];
			// The piece after the last newline is a line still being written.
			return readFileSync(stubLogPath, "utf8")
				.split("\n")
				.slice(0, -1)
				.map((line) => JSON.parse(line) as StubAutoRunInvocation)
				.filter(({ argv }) => argv[0] === "auto-run")
				.map(({ argv, stateRoot }) => ({ argv, stateRoot }));
		},
	};
}

export type StubEventSocket = {
	/** Resolves once the app's driver has connected and received the hello. */
	waitForClient: () => Promise<void>;
	emit: (name: string, payload: unknown) => void;
	close: () => Promise<void>;
};

/** Plays the daemon end of the provisional event-socket protocol. */
export function startStubEventSocket(
	stateRoot: string,
	collabId: string,
): Promise<StubEventSocket> {
	const clients = new Set<Socket>();
	let resolveClient: (() => void) | undefined;
	const firstClient = new Promise<void>((r) => {
		resolveClient = r;
	});
	const server = createServer((socket) => {
		clients.add(socket);
		socket.on("close", () => clients.delete(socket));
		socket.write(
			`${JSON.stringify({ type: "hello", engineVersion: "0.6.0-stub", protocolVersion: "1" })}\n`,
		);
		resolveClient?.();
	});
	const socketPath = join(stateRoot, "sockets", `events-${collabId}.sock`);
	return new Promise((resolve) =>
		server.listen(socketPath, () =>
			resolve({
				waitForClient: () => firstClient,
				emit(name, payload) {
					const frame = `${JSON.stringify({ type: "event", name, payload, ts: new Date().toISOString() })}\n`;
					for (const client of clients) client.write(frame);
				},
				close: () =>
					new Promise((r) => {
						for (const client of clients) client.destroy();
						server.close(() => r());
					}),
			}),
		),
	);
}
