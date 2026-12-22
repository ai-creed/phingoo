import type { ILink, ILinkProvider, Terminal } from "xterm";
import type {
	TerminalLinkCandidate,
	TerminalLinkResolution,
} from "../../../../shared/contracts/commands";
import { detectPlatform, shortcutHint } from "../../../app/shortcut-registry";
import type { files } from "../../../lib/desktop-client";
import {
	classifyCandidate,
	extractLinkCandidates,
	joinWrappedRows,
	type RawCandidate,
} from "./terminal-link-candidates";

export type TerminalLinkTarget = {
	relativePath: string;
	line: number | null;
	column: number | null;
};

export type TerminalLinkContext = {
	workspaceId: string;
	worktreeId: string;
	worktreeRoot: string;
	onOpen(target: TerminalLinkTarget): void;
};

export const LINK_ARMED_CLASS = "terminal-link-armed";

export function isLinkModifier(event: MouseEvent | KeyboardEvent): boolean {
	return detectPlatform() === "mac"
		? event.metaKey && !event.ctrlKey
		: event.ctrlKey && !event.metaKey;
}

type Deps = {
	term: Terminal;
	context: TerminalLinkContext;
	resolve: typeof files.resolveTerminalLinks;
	isModifier(event: MouseEvent | KeyboardEvent): boolean;
	document: Document;
};

type Row = {
	text: string;
	isWrapped: boolean;
	/** Where each UTF-16 unit of `text` is drawn. */
	units: { col: number; width: number }[];
};

type LineCandidate = {
	raw: RawCandidate;
	items: TerminalLinkCandidate[];
};

/** The wrapped run of rows around one buffer row, read at one moment. */
type Run = {
	firstRow: number;
	rows: Row[];
	rowOffsets: number[];
	text: string;
	candidates: LineCandidate[];
};

/** One pointer stay on one link; each entry onto a link starts a new one. */
type Hover = {
	key: string;
	link: ILink;
	run: Run;
	candidate: LineCandidate;
	/** Number of the newest request; an answer to an older number is ignored. */
	request: number;
	pending: boolean;
	/** Where the newest answered request says the link leads; null for no. */
	verdict: TerminalLinkTarget | null;
	hovered: boolean;
};

function readRow(term: Terminal, rowIndex: number): Row | null {
	const line = term.buffer.active.getLine(rowIndex);
	if (!line) return null;
	let text = "";
	const units: Row["units"] = [];
	for (let col = 0; col < line.length; col++) {
		const cell = line.getCell(col);
		if (!cell) continue;
		const width = cell.getWidth();
		// Width 0 is the right half of a wide character.
		if (width === 0) continue;
		const chars = cell.getChars() || " ";
		text += chars;
		for (let i = 0; i < chars.length; i++) units.push({ col, width });
	}
	return { text, isWrapped: line.isWrapped, units };
}

function readRun(term: Terminal, rowIndex: number, root: string): Run | null {
	let first = rowIndex;
	while (first > 0 && term.buffer.active.getLine(first)?.isWrapped) first--;
	const rows: Row[] = [];
	for (let index = first; ; index++) {
		const row = readRow(term, index);
		if (!row || (index > first && !row.isWrapped)) break;
		rows.push(row);
	}
	if (rows.length === 0) return null;
	const joined = joinWrappedRows(rows, 0);
	const candidates: LineCandidate[] = [];
	for (const raw of extractLinkCandidates(joined.text)) {
		const items = classifyCandidate(raw.text, root);
		if (items.length > 0) candidates.push({ raw, items });
	}
	return {
		firstRow: first,
		rows,
		rowOffsets: joined.rowOffsets,
		text: joined.text,
		candidates,
	};
}

/** Buffer position (1-based, as xterm ranges are) of one UTF-16 unit of the run. */
function cellOf(
	run: Run,
	offset: number,
): { col: number; width: number; row: number } {
	let row = run.rowOffsets.length - 1;
	while (row > 0 && run.rowOffsets[row] > offset) row--;
	const unit = run.rows[row].units[offset - run.rowOffsets[row]];
	return { col: unit.col, width: unit.width, row: run.firstRow + row };
}

function rangeOf(run: Run, raw: RawCandidate): ILink["range"] {
	const start = cellOf(run, raw.start);
	const end = cellOf(run, raw.end - 1);
	return {
		start: { x: start.col + 1, y: start.row + 1 },
		end: { x: end.col + end.width, y: end.row + 1 },
	};
}

function targetOf(
	candidate: LineCandidate,
	answers: TerminalLinkResolution[],
): TerminalLinkTarget | null {
	// Items are in preference order: the path as written wins over its a/ form.
	for (const item of candidate.items) {
		const hit = answers.find(
			(answer) => answer.kind === item.kind && answer.value === item.value,
		);
		if (hit) {
			return {
				relativePath: hit.relativePath,
				line: candidate.raw.line,
				column: candidate.raw.column,
			};
		}
	}
	return null;
}

export function createTerminalLinkProvider(
	deps: Deps,
): ILinkProvider & { dispose(): void } {
	const { term, context } = deps;
	let disposed = false;
	let modifierDown = false;
	let current: Hover | null = null;
	let lastLeft: { hover: Hover; link: ILink; event: MouseEvent } | null = null;
	let activation: Hover | null = null;
	let requestCount = 0;

	const hint = () => shortcutHint("⌘-click to open", "Ctrl-click to open");

	const paint = (hover: Hover) => {
		const decorations = (hover.link.decorations ??= {
			underline: false,
			pointerCursor: false,
		});
		const linked = hover.hovered && hover.verdict !== null;
		const armed = linked && modifierDown;
		decorations.underline = linked;
		decorations.pointerCursor = armed;
		const element = term.element;
		if (!element) return;
		if (linked) element.title = hint();
		else element.removeAttribute("title");
		element.classList.toggle(LINK_ARMED_CLASS, armed);
	};

	const runIsCurrent = (run: Run): boolean => {
		try {
			return (
				readRun(term, run.firstRow, context.worktreeRoot)?.text === run.text
			);
		} catch {
			return false;
		}
	};

	const open = (target: TerminalLinkTarget) => context.onOpen(target);

	const onAnswer = (
		hover: Hover,
		request: number,
		answers: TerminalLinkResolution[],
	) => {
		if (disposed || hover.request !== request) return;
		hover.pending = false;
		hover.verdict = runIsCurrent(hover.run)
			? targetOf(hover.candidate, answers)
			: null;
		if (activation === hover) {
			activation = null;
			if (hover.verdict) open(hover.verdict);
		}
		if (current === hover && hover.hovered) paint(hover);
	};

	const startRequest = (hover: Hover) => {
		const request = ++requestCount;
		hover.request = request;
		hover.pending = true;
		const items = hover.run.candidates.flatMap((candidate) => candidate.items);
		let answered: Promise<TerminalLinkResolution[]>;
		try {
			answered = Promise.resolve(
				deps.resolve(context.workspaceId, context.worktreeId, items),
			);
		} catch {
			answered = Promise.resolve([]);
		}
		void answered
			.catch(() => [] as TerminalLinkResolution[])
			.then((answers) => onAnswer(hover, request, answers));
	};

	const setModifier = (down: boolean) => {
		if (down === modifierDown) return;
		modifierDown = down;
		if (!current?.hovered) return;
		if (down) startRequest(current);
		paint(current);
	};

	const onKey = (event: KeyboardEvent) => setModifier(deps.isModifier(event));
	const onBlur = () => setModifier(false);
	deps.document.addEventListener("keydown", onKey);
	deps.document.addEventListener("keyup", onKey);
	deps.document.defaultView?.addEventListener("blur", onBlur);

	const makeLink = (run: Run, candidate: LineCandidate): ILink => {
		const range = rangeOf(run, candidate.raw);
		const text = run.text.slice(candidate.raw.start, candidate.raw.end);
		const key = `${text}@${range.start.y}:${range.start.x}-${range.end.y}:${range.end.x}`;
		const link: ILink = {
			range,
			text,
			decorations: { underline: false, pointerCursor: false },
			hover(event) {
				if (disposed) return;
				modifierDown = deps.isModifier(event);
				const left = lastLeft;
				lastLeft = null;
				// A row redraw makes xterm leave and re-enter the same link with one
				// mouse event and a fresh link object; that is not a new pointer entry.
				const redraw =
					left !== null &&
					left.event === event &&
					left.link !== link &&
					left.hover.key === key &&
					left.hover.run.text === run.text;
				let hover: Hover;
				if (redraw) {
					hover = left.hover;
					hover.link = link;
				} else {
					hover = {
						key,
						link,
						run,
						candidate,
						request: 0,
						pending: false,
						verdict: null,
						hovered: true,
					};
					startRequest(hover);
				}
				hover.hovered = true;
				current = hover;
				paint(hover);
				// xterm installs its own decorations object after this callback
				// returns, so a verdict already known must be painted after that.
				if (redraw) {
					void Promise.resolve().then(() => {
						if (current === hover && hover.hovered) paint(hover);
					});
				}
			},
			leave(event) {
				if (!current || current.link !== link) return;
				const hover = current;
				hover.hovered = false;
				paint(hover);
				current = null;
				lastLeft = { hover, link, event };
			},
			activate(event) {
				if (disposed || !deps.isModifier(event)) return;
				if (!current || current.link !== link) return;
				if (current.pending) {
					activation = current;
					return;
				}
				if (current.verdict) open(current.verdict);
			},
		};
		return link;
	};

	return {
		provideLinks(bufferLineNumber, callback) {
			if (disposed) {
				callback(undefined);
				return;
			}
			let run: Run | null = null;
			try {
				run = readRun(term, bufferLineNumber - 1, context.worktreeRoot);
			} catch {
				run = null;
			}
			if (!run || run.candidates.length === 0) {
				callback(undefined);
				return;
			}
			const links = run.candidates.map((candidate) => makeLink(run, candidate));
			callback(links);
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			deps.document.removeEventListener("keydown", onKey);
			deps.document.removeEventListener("keyup", onKey);
			deps.document.defaultView?.removeEventListener("blur", onBlur);
			activation = null;
			lastLeft = null;
			if (current) {
				current.hovered = false;
				paint(current);
				current = null;
			}
		},
	};
}
