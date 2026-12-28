import type React from "react";
import type {
	AutoRunDetail,
	AutoRunFacts,
} from "../../../../shared/contracts/auto-runs";
import { formatShortAge } from "../../workspace/logic/sidebar-shell-summary";
import { healthOf, healthSince } from "../logic/health";

export function HealthWord({
	run,
	now,
	detail = null,
}: {
	run: AutoRunFacts;
	now: number;
	detail?: AutoRunDetail | null;
}): React.ReactElement {
	const health = healthOf(run);
	const since = healthSince(run, detail);
	return (
		<span className={`hw hw--${health.key}`}>
			{health.word}
			{since !== null && (
				<span className="age">
					· {formatShortAge(now - Date.parse(since))} ago
				</span>
			)}
		</span>
	);
}
