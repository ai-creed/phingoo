import type React from "react";
import { Fragment, useEffect, useRef, useState } from "react";
import type {
	AutoRunDetail,
	AutoRunRow,
} from "../../../../shared/contracts/auto-runs";
import type { AutoRunEntry } from "../../../../shared/models/auto-run";
import { useFocusHandover } from "../hooks/use-focus-handover";
import { useTurnEntries } from "../hooks/use-turn-entries";
import { formatElapsed, formatStamp } from "../logic/ages";
import { gapMinutes, newestTurnOf } from "../logic/timeline";
import type { TurnEntries } from "../logic/turn-entries";
import { ReadingLine } from "./ReadingLine";

type Phase = AutoRunDetail["phases"][number];
type Turn = Phase["turns"][number];
type Open = { phases: ReadonlySet<string>; turns: ReadonlySet<string> };

const phaseKey = (phase: Phase) => `${phase.startedAt}-${phase.name}`;

const newestOf = (detail: AutoRunDetail) =>
	detail.phases[0] ? newestTurnOf(detail.phases[0]) : null;

/** Whether the newest turn of a running run is expanded. */
function isFollowing(detail: AutoRunDetail, open: Open): boolean {
	const newest = newestOf(detail);
	return (
		detail.run.state === "running" &&
		newest !== null &&
		open.phases.has(phaseKey(detail.phases[0])) &&
		open.turns.has(newest)
	);
}

function toggled(set: ReadonlySet<string>, key: string): Set<string> {
	const next = new Set(set);
	if (!next.delete(key)) next.add(key);
	return next;
}

/** A turn that starts while the newest one is followed opens by itself. */
function useOpenRows(detail: AutoRunDetail) {
	const [rows, setRows] = useState(() => {
		const newest = newestOf(detail);
		return {
			detail,
			phases: new Set(detail.phases.slice(0, 1).map(phaseKey)),
			turns: new Set(newest === null ? [] : [newest]),
		};
	});
	if (rows.detail !== detail) {
		const newest = newestOf(detail);
		const next = { ...rows, detail };
		if (
			newest !== null &&
			newest !== newestOf(rows.detail) &&
			isFollowing(rows.detail, rows)
		) {
			next.phases = new Set(rows.phases).add(phaseKey(detail.phases[0]));
			next.turns = new Set(rows.turns).add(newest);
		}
		setRows(next);
	}
	return {
		open: rows as Open,
		togglePhase: (key: string) =>
			setRows({ ...rows, phases: toggled(rows.phases, key) }),
		toggleTurn: (id: string) =>
			setRows({ ...rows, turns: toggled(rows.turns, id) }),
		collapseAll: () =>
			setRows({ ...rows, phases: new Set(), turns: new Set() }),
	};
}

function range(startedAt: string, endedAt: string | null, now: number): string {
	const end = endedAt === null ? "now" : formatStamp(endedAt, now);
	return `${formatStamp(startedAt, now)} → ${end}`;
}

const Chevron = ({ open }: { open: boolean }) => (
	<span className="chev" aria-hidden="true">
		{open ? "▾" : "▸"}
	</span>
);

function EntryLine({
	entry,
	now,
}: {
	entry: AutoRunEntry;
	now: number;
}): React.ReactElement {
	const { actor, kind, text, at } = entry;
	let look = "run";
	if (kind === "message") look = "said";
	else if (kind === "block" || kind === "event") look = kind;
	let label = "";
	if (kind === "block") {
		// whisper's handoff request is the block it writes itself.
		label = actor === "ai-whisper" ? "handoff · " : "handback · ";
	}
	return (
		<div className={`tle ${look}`}>
			<span className={`who ag--${actor}`}>{actor}</span>
			<span className="x">
				{label}
				{text}
			</span>
			<span className="spacer" />
			<span className="tm">{formatStamp(at, now)}</span>
		</div>
	);
}

function TurnEntryList({
	read,
	saidOnly,
	now,
	onRetry,
	onEarlier,
	heir,
}: {
	read: TurnEntries;
	saidOnly: boolean;
	now: number;
	onRetry: () => void;
	onEarlier: () => void;
	heir: React.RefObject<HTMLElement | null>;
}): React.ReactElement {
	const handover = useFocusHandover(heir);
	const { status, entries, nextCursor, stale } = read;
	const failure = status === "failed" && (
		<div className="tle err">
			<span className="x">can't read entries</span>
			<button
				type="button"
				className="idb-act"
				ref={handover}
				onClick={onRetry}
			>
				retry
			</button>
		</div>
	);
	return (
		<>
			{stale && failure}
			{entries.map((entry, index) => {
				const older = entries[index + 1];
				const gap = older ? gapMinutes(entry, older) : null;
				return (
					// Entries have no id, and whisper's can be equal in every field.
					<Fragment key={index}>
						{(!saidOnly || entry.kind !== "tool") && (
							<EntryLine entry={entry} now={now} />
						)}
						{!saidOnly && gap !== null && (
							<div className="tle gap">
								<span className="x">{gap}m with no entry</span>
							</div>
						)}
					</Fragment>
				);
			})}
			{status === "reading" && <ReadingLine>reading entries</ReadingLine>}
			{!stale && failure}
			{nextCursor !== null && (
				<button
					type="button"
					className="tle more"
					ref={handover}
					onClick={onEarlier}
				>
					show earlier entries of this turn
				</button>
			)}
		</>
	);
}

function TurnRow({
	turn,
	open,
	now,
	onToggle,
	...list
}: {
	turn: Turn;
	open: boolean;
	now: number;
	onToggle: () => void;
	read: TurnEntries;
	saidOnly: boolean;
	onRetry: () => void;
	onEarlier: () => void;
}): React.ReactElement {
	const head = useRef<HTMLButtonElement>(null);
	const { agent } = turn;
	return (
		<div className={`tlt ${agent}${open ? "" : " closed"}`} data-turn={turn.id}>
			<button
				type="button"
				className="tl-hd"
				ref={head}
				aria-expanded={open}
				onClick={onToggle}
			>
				<span className="node" />
				<Chevron open={open} />
				<span className={`nm ag--${agent}`}>{agent}</span>
				{agent !== "ai-whisper" && turn.summary !== null && (
					<span className="ti">{turn.summary}</span>
				)}
				<span className="spacer" />
				<span className="tm">{range(turn.startedAt, turn.endedAt, now)}</span>
			</button>
			{open && (
				<div className="tlt-body">
					<TurnEntryList {...list} now={now} heir={head} />
				</div>
			)}
		</div>
	);
}

function phaseFacts(phase: Phase, now: number): string {
	const facts: string[] = [];
	const { startedAt, endedAt } = phase;
	if (startedAt !== null) {
		const end = endedAt === null ? now : Date.parse(endedAt);
		facts.push(formatElapsed(end - Date.parse(startedAt)));
	}
	const rounds = Math.max(0, ...phase.turns.map((turn) => turn.round ?? 0));
	if (rounds > 0) facts.push(`${rounds} ${rounds === 1 ? "round" : "rounds"}`);
	return facts.join(" · ");
}

export function RunTimeline({
	row,
	detail,
	now,
}: {
	row: AutoRunRow;
	detail: AutoRunDetail;
	now: number;
}): React.ReactElement {
	const entries = useTurnEntries(row.run.id);
	const { open, togglePhase, toggleTurn, collapseAll } = useOpenRows(detail);
	const [saidOnly, setSaidOnly] = useState(false);
	const newest = newestOf(detail);
	const running = detail.run.state === "running";

	// Declared in this order: a newly expanded turn starts its first read
	// before the same show asks it to refresh.
	useEffect(() => {
		entries.setOpen(
			detail.phases
				.filter((phase) => open.phases.has(phaseKey(phase)))
				.flatMap((phase) => phase.turns.map((turn) => turn.id))
				.filter((id) => open.turns.has(id)),
		);
	});
	useEffect(() => {
		entries.observe(newest, running);
	}, [entries, detail, newest, running]);

	const filter = (only: boolean, label: string) => (
		<button
			type="button"
			className={saidOnly === only ? "on" : undefined}
			aria-pressed={saidOnly === only}
			onClick={() => setSaidOnly(only)}
		>
			{label}
		</button>
	);
	const following = isFollowing(detail, open);

	return (
		<>
			<div className="rv-sec-hd">
				<span>timeline · newest first</span>
				<div className="idb-seg">
					{filter(false, "everything")}
					{filter(true, "what they said")}
				</div>
				<span className="spacer" />
				<button type="button" className="idb-act" onClick={collapseAll}>
					collapse all
				</button>
				<span
					className={following ? "rv-tl-status hw hw--working" : "rv-tl-status"}
				>
					{following ? "following" : "nothing new"}
				</span>
			</div>
			<div className="rv-tl-list">
				<div className="tlx">
					{detail.phases.map((phase) => {
						const key = phaseKey(phase);
						const expanded = open.phases.has(key);
						return (
							<div className={expanded ? "tlp" : "tlp closed"} key={key}>
								<button
									type="button"
									className="tl-hd"
									aria-expanded={expanded}
									onClick={() => togglePhase(key)}
								>
									<span className="node" />
									<Chevron open={expanded} />
									<span className="nm">
										{phase.name?.replaceAll("-", " ") ??
											"before the first phase"}
									</span>
									<span className="meta">{phaseFacts(phase, now)}</span>
									<span className="spacer" />
									{phase.startedAt !== null && (
										<span className="tm">
											{range(phase.startedAt, phase.endedAt, now)}
										</span>
									)}
								</button>
								{expanded && (
									<div className="tlp-body">
										{phase.turns.map((turn) => (
											<TurnRow
												key={turn.id}
												turn={turn}
												open={open.turns.has(turn.id)}
												now={now}
												onToggle={() => toggleTurn(turn.id)}
												read={entries.get(turn.id)}
												saidOnly={saidOnly}
												onRetry={() => entries.open(turn.id)}
												onEarlier={() => entries.earlier(turn.id)}
											/>
										))}
									</div>
								)}
							</div>
						);
					})}
				</div>
			</div>
		</>
	);
}
