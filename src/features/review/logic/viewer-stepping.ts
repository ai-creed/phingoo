export interface StepState {
	position: number;
	total: number;
	canPrev: boolean;
	canNext: boolean;
}

/**
 * entries are newest first, as readCommitHistory returns them. direction -1 = newer, +1 = older.
 * With no commit selected, older starts at the newest commit; there is nothing newer.
 */
export function stepCommit(
	entries: { sha: string }[],
	currentSha: string | null,
	direction: 1 | -1,
): string | null {
	const index = entries.findIndex((entry) => entry.sha === currentSha);
	if (index < 0) return direction === 1 ? (entries[0]?.sha ?? null) : null;
	return entries[index + direction]?.sha ?? null;
}

export function commitStepState(
	entries: { sha: string }[],
	currentSha: string | null,
): StepState {
	const index = entries.findIndex((entry) => entry.sha === currentSha);
	return {
		position: index + 1,
		total: entries.length,
		canPrev: index > 0,
		canNext: index < entries.length - 1,
	};
}

export function stepChangedFile(
	changes: { path: string }[],
	currentPath: string | null,
	direction: 1 | -1,
): string | null {
	if (changes.length === 0) return null;
	const index = changes.findIndex((change) => change.path === currentPath);
	if (index < 0) {
		return (direction === 1 ? changes[0] : changes[changes.length - 1]).path;
	}
	if (changes.length === 1) return null;
	return changes[(index + direction + changes.length) % changes.length].path;
}

export function changedStepState(
	changes: { path: string }[],
	currentPath: string | null,
): StepState {
	const index = changes.findIndex((change) => change.path === currentPath);
	const canStep = changes.length > 1;
	return {
		position: index + 1,
		total: changes.length,
		canPrev: canStep,
		canNext: canStep,
	};
}
