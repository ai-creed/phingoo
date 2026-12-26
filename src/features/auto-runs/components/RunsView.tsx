import type React from "react";
import { useEffect, useState } from "react";
import type { AutoRunsState } from "../../../../shared/contracts/auto-runs";
import {
	pluginStatusLabel,
	pluginStatusWord,
} from "../../plugins/logic/plugin-status-label";
import { formatShortAge } from "../../workspace/logic/sidebar-shell-summary";
import { ReadingLine } from "./ReadingLine";
import { RunsBoard } from "./RunsBoard";

const COUNT_POLL_MS = 60_000;

function useNow(): number {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);
	return now;
}

function useCompletedRunCount(): number | null {
	const [count, setCount] = useState<number | null>(null);
	useEffect(() => {
		let live = true;
		const read = async () => {
			const next = await window.phingoo?.insights?.completedRunCount?.();
			if (live) setCount(next ?? null);
		};
		void read();
		const timer = setInterval(() => void read(), COUNT_POLL_MS);
		return () => {
			live = false;
			clearInterval(timer);
		};
	}, []);
	return count;
}

function liveLine(state: AutoRunsState, now: number): string | null {
	if (state.kind === "error") {
		return `last read failed ${formatShortAge(now - state.failedAt)} ago · retrying`;
	}
	if (state.kind !== "ready") return null;
	const source =
		state.shownRoot === null
			? "live from whisper"
			: `live from whisper at ${state.shownRoot}`;
	return `${source} · refreshed ${formatShortAge(now - state.readAt)} ago`;
}

function Body({
	host,
	state,
	now,
	onOpen,
	onOpenPlugins,
}: {
	host: "overlay" | "window";
	state: AutoRunsState;
	now: number;
	onOpen: (runId: string) => void;
	onOpenPlugins?: () => void;
}): React.ReactElement {
	switch (state.kind) {
		case "loading":
			return <ReadingLine>reading runs</ReadingLine>;
		case "ready":
			return state.runs.length > 0 ? (
				<RunsBoard rows={state.runs} now={now} onOpen={onOpen} />
			) : (
				<div className="idb-state rb-state">
					<span className="glyph">◌</span>
					<div className="h">No auto-runs in flight</div>
					<p className="p">
						Runs appear here when you start one with whisper, and stay until
						their worktree is removed.
					</p>
				</div>
			);
		case "error":
			return (
				<div className="idb-state idb-state--error rb-state">
					<span className="glyph">×</span>
					<div className="h">Can't read runs from whisper</div>
					<p className="p">{state.message}</p>
					<button
						type="button"
						className="idb-act"
						onClick={() => void window.phingoo?.autoRuns?.refresh()}
					>
						retry
					</button>
				</div>
			);
		case "too-old":
			return (
				<div className="idb-state rb-state">
					<span className="glyph">◌</span>
					<div className="h">This view needs a newer whisper</div>
					<p className="p">
						Installed: whisper {state.version}. The rest of the app is
						unaffected.
					</p>
				</div>
			);
		case "plugin":
			return (
				<div className="idb-state rb-state">
					<span className="glyph">◌</span>
					<div className="h">
						The whisper plugin is {pluginStatusWord(state.status)}
					</div>
					<p className="p">{pluginStatusLabel(state.status)}</p>
					{host === "overlay" && onOpenPlugins && (
						<button type="button" className="idb-act" onClick={onOpenPlugins}>
							open plugins
						</button>
					)}
				</div>
			);
	}
}

export function RunsView({
	host,
	state,
	initialRunId,
	onOpenPlugins,
}: {
	host: "overlay" | "window";
	state: AutoRunsState;
	initialRunId: string | null;
	onOpenPlugins?: () => void;
}): React.ReactElement {
	const [runId, setRunId] = useState(initialRunId);
	const now = useNow();
	const completed = useCompletedRunCount();

	// Loading says nothing about the run yet, so an initial one is held.
	const gone =
		runId !== null &&
		state.kind !== "loading" &&
		!(state.kind === "ready" && state.runs.some((r) => r.run.id === runId));
	if (gone) setRunId(null);

	useEffect(() => {
		void window.phingoo?.autoRuns?.setView({ visible: true, runId });
	}, [runId]);
	useEffect(
		() => () => {
			void window.phingoo?.autoRuns?.setView({ visible: false, runId: null });
		},
		[],
	);

	return (
		<>
			<div className="idb-body">
				{runId !== null ? (
					<section data-testid="run-view" />
				) : (
					<Body
						host={host}
						state={state}
						now={now}
						onOpen={setRunId}
						onOpenPlugins={onOpenPlugins}
					/>
				)}
			</div>
			<div className="idb-foot">
				<span>
					{state.kind === "ready" &&
						completed !== null &&
						`${completed} workflow ${completed === 1 ? "run" : "runs"} completed in the last 7 days`}
				</span>
				<span>{liveLine(state, now)}</span>
			</div>
		</>
	);
}
