import type React from "react";
import { useEffect, useRef } from "react";
import type {
	AutoRunDetail,
	AutoRunRow,
} from "../../../../shared/contracts/auto-runs";
import { formatShortAge } from "../../workspace/logic/sidebar-shell-summary";
import { workflowTypeLabel } from "../../workflows/logic/workflow-lens";
import { useFocusHandover } from "../hooks/use-focus-handover";
import { useNow } from "../hooks/use-now";
import { usePeekStream } from "../hooks/use-peek-stream";
import { useRunDetail } from "../hooks/use-run-detail";
import { formatElapsed } from "../logic/ages";
import { bannerOf } from "../logic/banner";
import { healthSince } from "../logic/health";
import { AgentPane } from "./AgentPane";
import { HealthWord } from "./HealthWord";
import { ReadingLine } from "./ReadingLine";
import { RunFacts } from "./RunFacts";
import { RunHistory } from "./RunHistory";
import { RunTimeline } from "./RunTimeline";
import { SessionPeek } from "./SessionPeek";

function PhaseStrip({
	phases,
	now,
}: {
	phases: AutoRunDetail["phases"];
	now: number;
}): React.ReactElement {
	// whisper lists the newest phase first.
	const oldestFirst = [...phases].reverse();
	return (
		<>
			{oldestFirst.map((phase, index) => {
				const { name, startedAt, endedAt } = phase;
				let state = "";
				if (endedAt !== null) state = "done";
				else if (index === oldestFirst.length - 1) state = "now";
				return (
					<span
						className={state ? `rv-phase ${state}` : "rv-phase"}
						key={`${startedAt}-${name}`}
					>
						{state === "done" && "✓ "}
						{state === "now" && "▸ "}
						{name?.replaceAll("-", " ") ?? "before the first phase"}
						{startedAt !== null && (
							<span className="rv-meta">
								{" "}
								{formatElapsed(
									(endedAt === null ? now : Date.parse(endedAt)) -
										Date.parse(startedAt),
								)}
							</span>
						)}
					</span>
				);
			})}
		</>
	);
}

export function RunView({
	row,
	onBack,
}: {
	row: AutoRunRow;
	onBack: () => void;
}): React.ReactElement {
	const { run, workspace } = row;
	const now = useNow();
	const { detail, readAt, failure, retry } = useRunDetail(run.id);
	const peeks = usePeekStream(run.id);
	const backRef = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		backRef.current?.focus();
	}, []);
	const retryRef = useFocusHandover(backRef);
	const peekRef = useFocusHandover(backRef);

	const fresh = failure ? null : detail;
	const since = healthSince(run, fresh);
	const banner = bannerOf(
		run,
		since === null ? null : formatShortAge(now - Date.parse(since)),
	);
	// Without a detail, a failed read leaves nothing to wait for.
	const reading = !detail && !failure;
	const agents = [...(detail?.agents ?? [])].sort(
		(a, b) =>
			Number(b.role === "implementer") - Number(a.role === "implementer"),
	);

	return (
		<section className="rv" data-testid="run-view">
			<div className="rv-top">
				<button
					type="button"
					className="rv-back"
					ref={backRef}
					onClick={onBack}
				>
					‹ runs
				</button>
				<span className="rv-name">{run.name}</span>
				<span className="rv-meta">
					{workspace?.name ?? `${row.repoName} · not a workspace`} ·{" "}
					{workflowTypeLabel(run.type)} · {run.branch} · running{" "}
					{formatElapsed(now - Date.parse(run.createdAt))}
				</span>
				<span className="spacer" />
				{failure && readAt !== null && (
					<span className="rv-stale">
						can't refresh · last read {formatShortAge(now - readAt)} ago
					</span>
				)}
				<HealthWord run={run} now={now} detail={fresh} />
				<button
					type="button"
					className="idb-act primary"
					disabled={row.jump === null}
					onClick={() => void window.phingoo?.autoRuns?.jump?.(run.id)}
				>
					{row.jump?.label ?? "no session to go to"}
				</button>
			</div>

			{banner && (
				<div className={`rv-banner ${banner.tone}`}>
					<b>{banner.title}.</b> <span className="why">{banner.text}</span>
				</div>
			)}

			{(reading || detail) && (
				<div className="rv-phases">
					{detail ? (
						<PhaseStrip phases={detail.phases} now={now} />
					) : (
						<ReadingLine>reading the phases</ReadingLine>
					)}
				</div>
			)}

			<RunFacts row={row} />

			{run.state !== "setup_failed" && (reading || detail) && (
				<div className="rv-agents">
					{detail ? (
						agents.map((agent) => (
							<AgentPane key={agent.agent} row={row} agent={agent} now={now}>
								<SessionPeek
									stream={peeks}
									agent={agent}
									now={now}
									regionRef={peekRef}
								/>
							</AgentPane>
						))
					) : (
						<ReadingLine>reading what they said</ReadingLine>
					)}
				</div>
			)}

			<div className="rv-lower">
				<div className="rv-tl">
					{detail ? (
						<RunTimeline key={run.id} row={row} detail={detail} now={now} />
					) : (
						<>
							<div className="rv-sec-hd">timeline · newest first</div>
							<div className="rv-tl-list">
								{reading && <ReadingLine>reading the timeline</ReadingLine>}
								{failure && (
									<div className="ld-err">
										<p>Could not read this run's timeline.</p>
										<p className="why">{failure.message}</p>
										<button
											type="button"
											className="idb-act"
											ref={retryRef}
											onClick={retry}
										>
											retry
										</button>
									</div>
								)}
							</div>
						</>
					)}
				</div>
				<div className="rv-hist">
					{detail ? (
						<RunHistory row={row} history={detail.history} />
					) : (
						<>
							<div className="rv-sec-hd">halts and resumes</div>
							<div className="rv-hist-list">
								{reading && (
									<ReadingLine>reading halts and resumes</ReadingLine>
								)}
								{failure && <div className="hx-none">Not loaded.</div>}
							</div>
						</>
					)}
				</div>
			</div>
		</section>
	);
}
