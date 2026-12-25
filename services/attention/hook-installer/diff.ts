// Minimal line diff for dry-run output. Config files are a few hundred lines
// at most, so the quadratic LCS table is fine.

export function lineDiff(
	before: string | null,
	after: string | null,
	context = 2,
): string {
	if (before === after) return "";
	const a = before === null ? [] : before.split("\n");
	const b = after === null ? [] : after.split("\n");
	const n = a.length;
	const m = b.length;
	const lcs: number[][] = Array.from({ length: n + 1 }, () =>
		new Array<number>(m + 1).fill(0),
	);
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) {
			lcs[i][j] =
				a[i] === b[j]
					? lcs[i + 1][j + 1] + 1
					: Math.max(lcs[i + 1][j], lcs[i][j + 1]);
		}
	}
	const ops: { tag: " " | "-" | "+"; text: string }[] = [];
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (a[i] === b[j]) {
			ops.push({ tag: " ", text: a[i] });
			i++;
			j++;
		} else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
			ops.push({ tag: "-", text: a[i++] });
		} else {
			ops.push({ tag: "+", text: b[j++] });
		}
	}
	while (i < n) ops.push({ tag: "-", text: a[i++] });
	while (j < m) ops.push({ tag: "+", text: b[j++] });

	const keep = new Array<boolean>(ops.length).fill(false);
	ops.forEach((op, k) => {
		if (op.tag === " ") return;
		for (
			let c = Math.max(0, k - context);
			c <= Math.min(ops.length - 1, k + context);
			c++
		) {
			keep[c] = true;
		}
	});
	const out: string[] = [];
	if (before === null) out.push("(new file)");
	if (after === null) out.push("(file removed)");
	let gap = false;
	ops.forEach((op, k) => {
		if (!keep[k]) {
			gap = true;
			return;
		}
		if (gap && out.length > 0) out.push("@@");
		gap = false;
		out.push(`${op.tag}${op.text}`);
	});
	return out.join("\n");
}
