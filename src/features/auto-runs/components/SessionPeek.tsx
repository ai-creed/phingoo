import "xterm/css/xterm.css";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { Terminal } from "xterm";
import type { AutoRunAgentView } from "../../../../shared/contracts/auto-runs";
import { TERMINAL_FONT_FAMILY } from "../../terminals/logic/terminal-registry";
import { terminalThemeFor } from "../../terminals/logic/terminal-themes";
import { formatShortAge } from "../../workspace/logic/sidebar-shell-summary";
import { useDocumentPalette } from "../hooks/use-document-palette";
import type { PeekStream } from "../hooks/use-peek-stream";
import { PEEK_ROWS, peekTopRow } from "../logic/peek-window";
import { ReadingLine } from "./ReadingLine";

const LABEL = "live session · last screen · read-only";

function lowestRowWithText(term: Terminal): number {
	const buffer = term.buffer.active;
	for (let row = term.rows - 1; row >= 0; row--) {
		if (buffer.getLine(row)?.translateToString(true).trim()) return row;
	}
	return -1;
}

// xterm leaves timers and frames it never cancels, and they throw on a disposed
// terminal; this lets the queued writes and the frames they ask for run first.
function release(term: Terminal): void {
	term.element?.remove();
	term.write("", () =>
		requestAnimationFrame(() => requestAnimationFrame(() => term.dispose())),
	);
}

function PeekScreen({
	stream,
	agent,
	cols,
	rows,
}: {
	stream: PeekStream;
	agent: string;
	cols: number;
	rows: number;
}): React.ReactElement {
	const theme = terminalThemeFor(useDocumentPalette());
	const hostRef = useRef<HTMLDivElement>(null);
	const termRef = useRef<Terminal | null>(null);
	const [topRow, setTopRow] = useState(0);
	const [rowHeight, setRowHeight] = useState(0);

	// Nothing may listen to `onData`: xterm answers some escape sequences there
	// even with its input disabled.
	useEffect(() => {
		const host = hostRef.current!;
		const term = new Terminal({
			cols,
			rows,
			scrollback: 0,
			disableStdin: true,
			cursorBlink: false,
			fontFamily: TERMINAL_FONT_FAMILY,
			fontSize: 11,
			theme,
		});
		termRef.current = term;
		term.open(host);
		let disposed = false;
		term.onRender(() => {
			// Not from `host`: after a remount it holds the next terminal's screen.
			const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
			if (!disposed) setRowHeight((screen?.offsetHeight ?? 0) / term.rows);
		});
		const drawn = () => {
			if (disposed) return;
			// An escape sequence in the log can ask for a blinking cursor.
			term.options.cursorBlink = false;
			setTopRow(peekTopRow(lowestRowWithText(term), term.rows));
		};
		const detach = stream.attach(agent, (event) => {
			if (event.kind === "unavailable") return;
			// Written, not `term.reset()`, which would overtake queued writes.
			if (event.kind === "reset") term.write("\x1bc");
			term.write(event.bytes, drawn);
		});
		return () => {
			disposed = true;
			detach();
			termRef.current = null;
			release(term);
		};
		// Size and theme changes are applied to the live terminal below.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [stream, agent]);

	useEffect(() => {
		const term = termRef.current;
		if (!term || (term.cols === cols && term.rows === rows)) return;
		term.resize(cols, rows);
		setTopRow(peekTopRow(lowestRowWithText(term), rows));
	}, [cols, rows]);

	useEffect(() => {
		if (termRef.current) termRef.current.options.theme = theme;
	}, [theme]);

	return (
		<div
			className="rv-peek-window"
			data-top-row={topRow}
			style={{ height: rowHeight * Math.min(PEEK_ROWS, rows) || undefined }}
		>
			<div
				className="rv-peek-host"
				ref={hostRef}
				inert
				style={{ transform: `translateY(-${(topRow / rows) * 100}%)` }}
			/>
		</div>
	);
}

export function SessionPeek({
	stream,
	agent,
	now,
	regionRef,
}: {
	stream: PeekStream;
	agent: AutoRunAgentView;
	now: number;
	regionRef?: React.Ref<HTMLDivElement>;
}): React.ReactElement {
	const background = terminalThemeFor(useDocumentPalette()).background;
	const [log, setLog] = useState({
		lost: false,
		started: false,
		appendedAt: null as number | null,
	});
	const name = agent.agent;
	useEffect(
		() =>
			stream.attach(name, (event) =>
				setLog((previous) => {
					if (event.kind === "unavailable") {
						return { ...previous, lost: true, started: false };
					}
					const appendedAt =
						event.kind === "append" ? event.at : previous.appendedAt;
					return { lost: false, started: true, appendedAt };
				}),
			),
		[stream, name],
	);

	let notice: string | null = null;
	if (agent.peek === "ended") notice = "session ended";
	else if (agent.peek === "no-log") notice = "no session log yet";
	else if (agent.peek === "unavailable" || log.lost) {
		notice = "session log unavailable";
	}
	if (notice !== null) {
		return (
			<div className="rv-live">
				<div className="rv-peek rv-peek--none">{notice}</div>
			</div>
		);
	}

	const outputAt =
		log.appendedAt ??
		(agent.lastOutputAt === null ? null : Date.parse(agent.lastOutputAt));
	return (
		<div className="rv-live">
			<div className="rv-peek-lbl">
				<span>{LABEL}</span>
				<span className="spacer" />
				{log.started && outputAt !== null && (
					<span className="rv-peek-age">
						output {formatShortAge(now - outputAt)} ago
					</span>
				)}
			</div>
			<div
				className="rv-peek"
				ref={regionRef}
				role="region"
				aria-label={LABEL}
				tabIndex={0}
				style={{ background }}
			>
				{!log.started && <ReadingLine>attaching to the session</ReadingLine>}
				<PeekScreen
					stream={stream}
					agent={name}
					cols={agent.screen.cols}
					rows={agent.screen.rows}
				/>
			</div>
		</div>
	);
}
