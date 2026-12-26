import { vi } from "vitest";
import type { AutoRun } from "../../../../shared/models/auto-run";
import type { AutoRunCli } from "../../../../services/plugins/whisper/auto-runs/auto-run-cli";
import { createAutoRunsService } from "../../../../services/plugins/whisper/auto-runs/auto-runs-service";
import { createOrigins } from "../../../../services/plugins/whisper/auto-runs/origins";
import { makeRow, makeRun, makeShow } from "./make-auto-run-json";

type Deps = Parameters<typeof createAutoRunsService>[0];

export function makeAutoRunsService(over: Partial<Deps> = {}) {
	const list = vi.fn<AutoRunCli["list"]>(async () => ({
		ok: true,
		data: [makeRun()],
	}));
	const show = vi.fn<AutoRunCli["show"]>(async (runId) => ({
		ok: true,
		data: makeShow(makeRun({ id: runId })),
	}));
	const turn = vi.fn<AutoRunCli["turn"]>(async () => ({
		ok: true,
		data: { entries: [], nextCursor: null },
	}));
	const cli: AutoRunCli = { list, show, turn, stop: vi.fn() };
	const buildRows = vi.fn(async (runs: AutoRun[]) =>
		runs.map((run) => makeRow({ run })),
	);
	const service = createAutoRunsService({
		cli,
		buildRows,
		shownRoot: async () => null,
		origins: async () =>
			createOrigins({
				liveTerminals: [],
				agentOf: () => null,
				closedTerminalWorkspace: () => null,
				workspaceName: () => null,
			}),
		wait: async () => {},
		stateRoot: "/nowhere/.ai-whisper",
		// A real path check settles on its own time, which fake timers cannot drive.
		resolveLog: async () => null,
		follow: () => ({ stop: () => {} }),
		...over,
	});
	return { service, list, show, turn, buildRows };
}
