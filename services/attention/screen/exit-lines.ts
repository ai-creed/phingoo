import type { RowMark } from "../../pty-inspect/pty-mirror.js";

/** The lines of one terminal, on whatever rows of its screen they are by now. */
export type TerminalLines = {
	/** Whether the screen keeps its lines. The alternate one does not. */
	isLasting(): boolean;
	mark(row: number): RowMark | null;
};

/**
 * Tells the line that an agent printed as it left from those of the agents before
 * it. The same command run twice leaves the same text, above it and below, so the
 * terminal itself is asked which line it is.
 */
export class ExitLines {
	private known: { mark: RowMark; isOld: boolean }[] = [];
	/** The row above the screen, now and when an agent was last there. */
	private above: RowMark | null = null;
	private oldAbove: RowMark | null = null;
	private wasVouched = false;

	constructor(private readonly lines: TerminalLines) {}

	/** Whether an agent was ever known to be here. */
	get vouched(): boolean {
		return this.wasVouched;
	}

	/** To be told the rows of all exit lines whenever the screen is read. */
	look(rows: readonly number[]): void {
		if (!this.lines.isLasting()) return;
		// An old one can come back into view as the screen grows.
		this.keep(({ mark, isOld }) => {
			const row = mark.row();
			return row !== null && (row >= 0 || isOld);
		});
		for (const row of rows) {
			if (this.known.some(({ mark }) => mark.row() === row)) continue;
			const mark = this.lines.mark(row);
			if (mark) this.known.push({ mark, isOld: false });
		}
		if (this.above !== this.oldAbove) this.above?.drop();
		this.above = this.lines.mark(-1);
	}

	/**
	 * An agent is there now, or the last exit has been told of: what was looked at
	 * is an earlier agent's. On the alternate screen that is what the normal one
	 * showed before.
	 */
	vouch(): void {
		this.wasVouched = true;
		for (const one of this.known) one.isOld = true;
		if (this.oldAbove !== this.above) this.oldAbove?.drop();
		this.oldAbove = this.above;
		if (!this.lines.isLasting()) return;
		// The row above the screen speaks for all that are further up.
		this.keep(({ mark }) => (mark.row() ?? -1) >= 0);
	}

	/** Null if nobody can know. */
	isOld(row: number): boolean | null {
		if (!this.lines.isLasting()) return null;
		const above = this.oldAbove?.row() ?? null;
		if (above !== null && row <= above) return true;
		return this.known.some(({ mark, isOld }) => isOld && mark.row() === row);
	}

	drop(): void {
		this.keep(() => false);
		this.above?.drop();
		this.oldAbove?.drop();
		this.above = this.oldAbove = null;
	}

	private keep(isKept: (one: { mark: RowMark; isOld: boolean }) => boolean) {
		this.known = this.known.filter((one) => {
			if (isKept(one)) return true;
			one.mark.drop();
			return false;
		});
	}
}
