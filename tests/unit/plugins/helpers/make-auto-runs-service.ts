import { vi } from "vitest";
import type { AutoRun } from "../../../../shared/models/auto-run";
import type { AutoRunCli } from "../../../../services/plugins/whisper/auto-runs/auto-run-cli";
import { createAutoRunsService } from "../../../../services/plugins/whisper/auto-runs/auto-runs-service";
import { makeRow, makeRun, makeShow } from "./make-auto-run-json";

type Deps = Parameters<typeof createAutoRunsService>[0];

export function makeAutoRunsService(over: Partial<Deps> = {}) {
	const list = vi.fn<AutoRunCli["list"]>(async () => ({
		ok: true,
		data: [makeRun()],
	}));
	const cli: AutoRunCli = {
		list,
		show: async () => ({ ok: true, data: makeShow(makeRun()) }),
		turn: async () => ({ ok: true, data: { entries: [], nextCursor: null } }),
	};
	const buildRows = vi.fn(async (runs: AutoRun[]) =>
		runs.map((run) => makeRow({ run })),
	);
	const service = createAutoRunsService({
		cli,
		buildRows,
		shownRoot: async () => null,
		...over,
	});
	return { service, list, buildRows };
}
