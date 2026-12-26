import type React from "react";
import type { AutoRunRow } from "../../../../shared/contracts/auto-runs";
import { isLive } from "../logic/health";
import { positionOf } from "../logic/position";
import { watchedBy } from "../logic/watched-by";

function Fact({
	label,
	value,
	sub,
}: {
	label: string;
	value: React.ReactNode;
	sub?: React.ReactNode;
}): React.ReactElement {
	return (
		<div className="rv-fact">
			<div className="k">{label}</div>
			<div className="v">{value}</div>
			{sub}
		</div>
	);
}

function Cells({
	progress,
}: {
	progress: NonNullable<AutoRunRow["run"]["progress"]>;
}): React.ReactElement {
	const { total, current } = progress;
	const done = Math.min(progress.done, total);
	const started = current !== null && done < total ? 1 : 0;
	const label = `${done} done, ${started} in progress, ${total - done - started} to go`;
	return (
		<div className="rv-cells" role="img" aria-label={label} title={label}>
			{Array.from({ length: total }, (_, i) => {
				let className = "";
				if (i < done) className = "d";
				else if (i < done + started) className = "n";
				return <i key={i} className={className} />;
			})}
		</div>
	);
}

function watchedFact(row: AutoRunRow): React.ReactElement {
	const watcher = watchedBy(row);
	if (!isLive(row.run)) {
		return <Fact label="watched by" value={watcher.text} />;
	}
	const nobody = watcher.kind === "nobody";
	return (
		<Fact
			label="watched by"
			value={nobody ? <span className="unwatched">nobody</span> : watcher.text}
			sub={
				<div className="s">
					{nobody
						? "no session is waiting on this run"
						: "waiting on this run now"}
				</div>
			}
		/>
	);
}

export function RunFacts({ row }: { row: AutoRunRow }): React.ReactElement {
	const { run } = row;
	const { progress, turn, restarts } = run;
	return (
		<div className="rv-facts">
			<Fact
				label="where it is"
				value={positionOf(run).row}
				sub={progress && progress.total > 0 && <Cells progress={progress} />}
			/>
			<Fact
				label="whose turn"
				value={
					turn ? (
						<span className={`ag--${turn.agent}`}>{turn.agent}</span>
					) : (
						"no open turn"
					)
				}
			/>
			{watchedFact(row)}
			<Fact
				label="resumes"
				value={`${run.judgementResumes} of ${run.maxJudgementResumes} by the supervisor`}
				sub={
					<div className="s">
						{`${run.operatorResumes} by you · ${restarts} ${restarts === 1 ? "restart" : "restarts"}`}
					</div>
				}
			/>
		</div>
	);
}
