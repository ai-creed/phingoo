export type PtyResizeGate = {
	/** The next fit must run and must send, whatever the box and size. */
	arm(): void;
	/**
	 * Ask before fitting; records the box when true.
	 * "direct" (measured callback, transition, manual refit, font size): true when armed, when no box is
	 * recorded yet, or when the box differs from the recorded one.
	 * "observer" (ResizeObserver): true only when a box is recorded and this one differs. It never starts
	 * the first fit after an attach and never fits just because the gate is armed.
	 */
	shouldFit(
		box: { width: number; height: number },
		source: "direct" | "observer",
	): boolean;
	/**
	 * Call after every fit that ran, live terminal or not: records the size and disarms.
	 * True when the size must go to the PTY; the caller sends only if the terminal is live.
	 */
	shouldSend(cols: number, rows: number): boolean;
};

export function createPtyResizeGate(): PtyResizeGate {
	let armed = false;
	let lastBox: { width: number; height: number } | null = null;
	let lastSize: { cols: number; rows: number } | null = null;

	return {
		arm() {
			armed = true;
		},
		shouldFit(box, source) {
			const changed =
				lastBox === null ||
				lastBox.width !== box.width ||
				lastBox.height !== box.height;
			// An observer callback at an unchanged box is the echo of a fit already done.
			const fit =
				source === "observer" ? lastBox !== null && changed : armed || changed;
			if (fit) lastBox = { width: box.width, height: box.height };
			return fit;
		},
		shouldSend(cols, rows) {
			const send =
				armed ||
				lastSize === null ||
				lastSize.cols !== cols ||
				lastSize.rows !== rows;
			lastSize = { cols, rows };
			armed = false;
			return send;
		},
	};
}
