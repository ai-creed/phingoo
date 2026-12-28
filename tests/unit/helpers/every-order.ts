/**
 * Runs `once` again and again until it has made every combination of choices.
 * It asks `choose` for one out of `options`; the choices must be the only thing
 * that differs between two runs. Resolves to the number of runs.
 */
export async function everyOrder(
	once: (choose: (options: number) => number) => Promise<void>,
): Promise<number> {
	let path: number[] = [];
	for (let runs = 1; ; runs++) {
		const sizes: number[] = [];
		await once((options) => {
			sizes.push(options);
			return path[sizes.length - 1] ?? 0;
		});
		const next = sizes.map((_, index) => path[index] ?? 0);
		while (
			next.length > 0 &&
			next[next.length - 1] + 1 >= sizes[next.length - 1]
		)
			next.pop();
		if (next.length === 0) return runs;
		next[next.length - 1]++;
		path = next;
	}
}
