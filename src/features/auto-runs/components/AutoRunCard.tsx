import type React from "react";
import type { AutoRunRow } from "../../../../shared/contracts/auto-runs";
import { positionOf } from "../logic/position";
import { HealthWord } from "./HealthWord";

export function AutoRunCard({
	row,
	now,
	onOpen,
}: {
	row: AutoRunRow;
	now: number;
	onOpen: (runId: string) => void;
}): React.ReactElement {
	return (
		<button
			type="button"
			className="run-card"
			onClick={(event) => {
				// The sidebar row around the card selects the session on any click.
				event.stopPropagation();
				onOpen(row.run.id);
			}}
		>
			<span className="run-card__position">{positionOf(row.run).card}</span>
			<HealthWord run={row.run} now={now} />
		</button>
	);
}
