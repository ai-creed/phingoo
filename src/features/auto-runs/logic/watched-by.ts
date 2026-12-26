import type { AutoRunRow } from "../../../../shared/contracts/auto-runs";
import { isLive } from "./health";

export function watchedBy(row: AutoRunRow): {
	kind: "supervisor" | "nobody" | "starter" | "none";
	text: string;
} {
	if (!isLive(row.run)) {
		return row.startedByName === null
			? { kind: "none", text: "–" }
			: { kind: "starter", text: `${row.startedByName} started it` };
	}
	return row.supervisorName === null
		? { kind: "nobody", text: "nobody is watching" }
		: { kind: "supervisor", text: row.supervisorName };
}
