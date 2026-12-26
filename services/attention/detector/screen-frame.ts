import type { ScreenFrame } from "./types.js";

// Structural slice of an xterm buffer (`@xterm/headless` and `@xterm/xterm`
// both satisfy it) so the pure detector never imports xterm.
export type BufferLike = {
	readonly baseY: number;
	readonly cursorX: number;
	readonly cursorY: number;
	readonly type?: string;
	getLine(
		y: number,
	): { translateToString(trimRight?: boolean): string } | undefined;
};

export function frameFromBuffer(
	buffer: BufferLike,
	size: { cols: number; rows: number },
	extra?: { title?: string | null; altScreen?: boolean },
): ScreenFrame {
	const lines: string[] = [];
	for (let i = 0; i < size.rows; i++) {
		lines.push(buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? "");
	}
	return {
		cols: size.cols,
		rows: size.rows,
		lines,
		cursorRow: buffer.cursorY,
		cursorCol: buffer.cursorX,
		altScreen: extra?.altScreen ?? buffer.type === "alternate",
		title: extra?.title ?? null,
	};
}

/** Build a frame from plain text (tests, the try-it page, pasted screens). */
export function frameFromText(
	text: string,
	size?: { cols?: number; rows?: number },
): ScreenFrame {
	const raw = text.replace(/\r\n/g, "\n").split("\n");
	const rows = size?.rows ?? raw.length;
	const lines = raw.slice(-rows).map((l) => l.replace(/\s+$/, ""));
	while (lines.length < rows) lines.push("");
	let cursorRow = 0;
	for (let i = lines.length - 1; i >= 0; i--) {
		if (lines[i] !== "") {
			cursorRow = i;
			break;
		}
	}
	return {
		cols: size?.cols ?? Math.max(80, ...lines.map((l) => l.length)),
		rows,
		lines,
		cursorRow,
		cursorCol: lines[cursorRow]?.length ?? 0,
		altScreen: false,
		title: null,
	};
}

/** Index of the last non-empty line, or -1. */
export function lastContentRow(frame: ScreenFrame): number {
	for (let i = frame.lines.length - 1; i >= 0; i--) {
		if (frame.lines[i].trim() !== "") return i;
	}
	return -1;
}

/**
 * The bottom `count` non-empty-terminated lines: agent TUIs draw their live
 * chrome (spinner, dialog, input box, footer) at the bottom of the content,
 * while everything above is transcript that may quote anything.
 */
export function bottomLines(frame: ScreenFrame, count: number): string[] {
	const end = lastContentRow(frame);
	if (end < 0) return [];
	return frame.lines.slice(Math.max(0, end - count + 1), end + 1);
}
