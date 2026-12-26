/** A control and what it is part of, noted while it is still on the page. */
export type HeldControl = {
	control: HTMLElement;
	runId?: string;
	turnId?: string;
};

export function heldControl(control: HTMLElement): HeldControl {
	return {
		control,
		runId: control.closest<HTMLElement>("[data-run-id]")?.dataset.runId,
		turnId: control.closest<HTMLElement>("[data-turn]")?.dataset.turn,
	};
}

export const isUsable = (control: Element): boolean =>
	control.isConnected && !control.matches(":disabled");

export function runRowIn(
	view: HTMLElement,
	runId: string | undefined,
): HTMLElement | undefined {
	return [...view.querySelectorAll<HTMLElement>("[data-run-id]")].find(
		(row) => row.dataset.runId === runId,
	);
}

/** Where the focus goes from `held`: back to it, else to the closest thing left of what it was part of. */
export function heirIn(view: HTMLElement, held: HeldControl): HTMLElement {
	if (isUsable(held.control)) return held.control;
	const turn = [...view.querySelectorAll<HTMLElement>("[data-turn]")].find(
		(el) => el.dataset.turn === held.turnId,
	);
	return (
		turn?.querySelector<HTMLElement>(".tl-hd") ??
		view.querySelector<HTMLElement>(".rv-back") ??
		runRowIn(view, held.runId) ??
		view
	);
}
