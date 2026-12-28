import type { AutoRunFacts } from "../../../../shared/contracts/auto-runs";

export function positionOf(run: AutoRunFacts): { row: string; card: string } {
	const { phase, progress, round } = run;
	if (phase === null) return { row: "not started", card: "not started" };
	const name = phase.replaceAll("-", " ");
	const at = (position: string) => `${name} · ${position}`;
	if (progress && progress.total > 0) {
		const { done, total, current } = progress;
		return current === null
			? {
					row: at(`${done} of ${total} tasks done`),
					card: at(`${done}/${total} done`),
				}
			: {
					row: at(`task ${current} of ${total}`),
					card: at(`task ${current}/${total}`),
				};
	}
	const text = round === null ? name : at(`round ${round}`);
	return { row: text, card: text };
}
