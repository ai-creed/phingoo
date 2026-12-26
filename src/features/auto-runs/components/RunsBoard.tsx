import type React from "react";
import type { AutoRunRow } from "../../../../shared/contracts/auto-runs";
import { workflowTypeLabel } from "../../workflows/logic/workflow-lens";
import { formatElapsed } from "../logic/ages";
import { healthOf } from "../logic/health";
import { positionOf } from "../logic/position";
import { watchedBy } from "../logic/watched-by";
import { HealthWord } from "./HealthWord";

const WATCHER_CLASS = {
	supervisor: undefined,
	nobody: "unwatched",
	starter: "rb-sub",
	none: "rb-sub",
} as const;

function RunRow({
	row,
	now,
	onOpen,
}: {
	row: AutoRunRow;
	now: number;
	onOpen: (runId: string) => void;
}): React.ReactElement {
	const { run, workspace } = row;
	const watcher = watchedBy(row);
	return (
		<div
			className="rb-row"
			role="button"
			tabIndex={0}
			data-run-id={run.id}
			onClick={() => onOpen(run.id)}
			onKeyDown={(event) => {
				if (event.key !== "Enter" && event.key !== " ") return;
				event.preventDefault();
				onOpen(run.id);
			}}
		>
			<div>
				<HealthWord run={run} now={now} />
			</div>
			<div>
				<div className="rb-name">{run.name}</div>
				<div className="rb-sub">
					{workspace?.name ?? row.repoName} · {workflowTypeLabel(run.type)}
					{workspace ? "" : " · not a workspace"}
				</div>
			</div>
			<div>
				<div>{positionOf(run).row}</div>
				{run.reason !== null && (
					<div className="rb-reason" title={run.reason}>
						{run.reason}
					</div>
				)}
			</div>
			<div>
				{run.turn ? (
					<span className={`ag--${run.turn.agent}`}>{run.turn.agent}</span>
				) : (
					<span className="rb-sub">no open turn</span>
				)}
			</div>
			<div>
				<span className={WATCHER_CLASS[watcher.kind]}>{watcher.text}</span>
			</div>
			<div className="rb-r">
				{formatElapsed(now - Date.parse(run.createdAt))}
			</div>
		</div>
	);
}

function Summary({ rows }: { rows: AutoRunRow[] }): React.ReactElement {
	const needs = rows.filter((r) => healthOf(r.run).needsOperator).length;
	const unwatched = rows.filter((r) => watchedBy(r).kind === "nobody").length;
	return (
		<div className="rb-sum">
			<b>
				{rows.length} {rows.length === 1 ? "run" : "runs"}
			</b>
			{" in flight or waiting on you · "}
			{needs > 0 ? (
				<span className="warn">
					{needs} {needs === 1 ? "needs" : "need"} you
				</span>
			) : (
				"none need you"
			)}
			{unwatched > 0 && (
				<>
					{" · "}
					<span className="unwatched">{unwatched} unwatched</span>
				</>
			)}
		</div>
	);
}

export function RunsBoard({
	rows,
	now,
	onOpen,
}: {
	rows: AutoRunRow[];
	now: number;
	onOpen: (runId: string) => void;
}): React.ReactElement {
	const groups = [
		{
			label: "needs you",
			className: "rb-group needs",
			rows: rows.filter((r) => healthOf(r.run).needsOperator),
		},
		{
			label: "in flight",
			className: "rb-group",
			rows: rows.filter((r) => !healthOf(r.run).needsOperator),
		},
	];
	return (
		<div className="rb">
			<Summary rows={rows} />
			<div className="rb-grid">
				<div className="rb-hd">
					<div>status</div>
					<div>run</div>
					<div>where it is</div>
					<div>whose turn</div>
					<div>watched by</div>
					<div className="rb-r">running</div>
				</div>
				{groups.map(
					(group) =>
						group.rows.length > 0 && (
							<div className="rb-section" key={group.label}>
								<div className={group.className}>
									{group.label} ({group.rows.length})
								</div>
								{group.rows.map((row) => (
									<RunRow
										key={row.run.id}
										row={row}
										now={now}
										onOpen={onOpen}
									/>
								))}
							</div>
						),
				)}
			</div>
		</div>
	);
}
