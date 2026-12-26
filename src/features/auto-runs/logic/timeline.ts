import type { AutoRunDetail } from "../../../../shared/contracts/auto-runs";
import type { AutoRunEntry } from "../../../../shared/models/auto-run";

const GAP_MS = 5 * 60_000;

export function newestTurnOf(
	phase: AutoRunDetail["phases"][number],
): string | null {
	const newest =
		phase.turns.find((turn) => turn.agent !== "ai-whisper") ?? phase.turns[0];
	return newest?.id ?? null;
}

export function gapMinutes(
	newer: AutoRunEntry,
	older: AutoRunEntry,
): number | null {
	const gap = Date.parse(newer.at) - Date.parse(older.at);
	return gap > GAP_MS ? Math.floor(gap / 60_000) : null;
}
