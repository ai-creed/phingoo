import type React from "react";
import { useEffect, useRef, useState } from "react";
import type { AutoRunsState } from "../../../../shared/contracts/auto-runs";
import {
	pluginStatusLabel,
	pluginStatusWord,
} from "../../plugins/logic/plugin-status-label";
import { formatShortAge } from "../../workspace/logic/sidebar-shell-summary";
import { useFocusHandover } from "../hooks/use-focus-handover";
import { useNow } from "../hooks/use-now";
import { ReadingLine } from "./ReadingLine";
import { RunView } from "./RunView";
import { RunsBoard } from "./RunsBoard";

const COUNT_POLL_MS = 60_000;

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
	retryRef,
}: {
	host: "overlay" | "window";
	state: AutoRunsState;
	now: number;
	retryRef: React.Ref<HTMLButtonElement>;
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
						ref={retryRef}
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
	homeSignal = 0,
	onOpenPlugins,
}: {
	host: "overlay" | "window";
	state: AutoRunsState;
	initialRunId: string | null;
	/** Each change asks for the board. */
	homeSignal?: number;
	onOpenPlugins?: () => void;
}): React.ReactElement {
	const [runId, setRunId] = useState(initialRunId);
	const now = useNow();
	const completed = useCompletedRunCount();

	// The run the operator was told is no longer listed.
	const [goneId, setGoneId] = useState<string | null>(null);
	const [seenHome, setSeenHome] = useState(homeSignal);
	const listed = (id: string) =>
		state.kind === "ready" && state.runs.some((r) => r.run.id === id);
	const row =
		state.kind === "ready"
			? state.runs.find((r) => r.run.id === runId)
			: undefined;

	if (homeSignal !== seenHome) {
		setSeenHome(homeSignal);
		setRunId(null);
	}
	// Loading says nothing about the run yet, so an initial one is held.
	if (runId !== null && state.kind !== "loading" && !row) {
		setRunId(null);
		setGoneId(state.kind === "ready" ? runId : null);
	}
	if (goneId !== null && (state.kind !== "ready" || listed(goneId))) {
		setGoneId(null);
	}

	const openRun = (id: string) => {
		setGoneId(null);
		setRunId(id);
	};

	// The detail is asked for only once the run view is there to receive it.
	const openId = row?.run.id ?? null;
	useEffect(() => {
		void window.phingoo?.autoRuns?.setView({ visible: true, runId: openId });
	}, [openId]);
	useEffect(
		() => () => {
			void window.phingoo?.autoRuns?.setView({ visible: false, runId: null });
		},
		[],
	);

	const bodyRef = useRef<HTMLDivElement>(null);
	const openedRef = useRef<string | null>(null);
	const retryRef = useFocusHandover(bodyRef);
	useEffect(() => {
		if (runId !== null) {
			openedRef.current = runId;
			return;
		}
		const left = openedRef.current;
		openedRef.current = null;
		const body = bodyRef.current;
		if (left === null || !body) return;
		const leftRow = [
			...body.querySelectorAll<HTMLElement>("[data-run-id]"),
		].find((el) => el.dataset.runId === left);
		if (leftRow) leftRow.focus();
		// Focus fell out with the run view; keep it where Escape is still heard.
		else if (document.activeElement === document.body) body.focus();
	}, [runId]);

	const open = runId !== null;
	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			// The detached window is all this view's; the main window is not.
			const surface =
				host === "overlay"
					? bodyRef.current?.closest(".insights-overlay")
					: null;
			if (surface && !surface.contains(event.target as Node)) return;
			event.preventDefault();
			setRunId(null);
		};
		// Capture, so this runs before the overlay's own Escape closes it.
		document.addEventListener("keydown", onKeyDown, true);
		return () => document.removeEventListener("keydown", onKeyDown, true);
	}, [open, host]);

	return (
		<>
			<div className="idb-body" ref={bodyRef} tabIndex={-1}>
				{row ? (
					<RunView key={row.run.id} row={row} onBack={() => setRunId(null)} />
				) : (
					<>
						{goneId !== null && runId === null && (
							<div className="rb-note" role="status">
								That run is no longer listed.
							</div>
						)}
						<Body
							host={host}
							state={state}
							now={now}
							onOpen={openRun}
							onOpenPlugins={onOpenPlugins}
							retryRef={retryRef}
						/>
					</>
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
