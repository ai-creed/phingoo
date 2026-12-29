import type { PtyMirror } from "../../pty-inspect/pty-mirror.js";
import type { ScreenFrame } from "../types.js";
import type { TerminalLines } from "./exit-lines.js";

export type MirrorView = Pick<
	PtyMirror,
	"cols" | "rows" | "altScreen" | "buffer" | "title"
>;

export type MarkedMirror = Pick<PtyMirror, "altScreen" | "markRow">;

export function frameFromMirror(mirror: MirrorView): ScreenFrame {
	const { buffer, cols, rows } = mirror;
	const lines: string[] = [];
	for (let i = 0; i < rows; i++) {
		lines.push(buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? "");
	}
	return {
		cols,
		rows,
		lines,
		cursorRow: buffer.cursorY,
		cursorCol: buffer.cursorX,
		altScreen: mirror.altScreen,
		title: mirror.title,
	};
}

export function linesOfMirror(
	mirrorOf: () => MarkedMirror | undefined,
): TerminalLines {
	return {
		isLasting: () => mirrorOf()?.altScreen === false,
		mark: (row) => mirrorOf()?.markRow(row) ?? null,
	};
}
