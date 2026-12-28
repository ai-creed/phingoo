const LAST_WITHOUT_AUTO_RUN_FACTS = [0, 24, 0];
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-[\w.-]+)?(?:\+[\w.-]+)?$/;

export function supportsAutoRunFacts(engineVersion: string): boolean {
	const match = SEMVER.exec(engineVersion);
	// An unrecognized version may read: the shape of `list` output decides then.
	if (match === null) return true;
	for (const [index, floor] of LAST_WITHOUT_AUTO_RUN_FACTS.entries()) {
		const part = Number(match[index + 1]);
		if (part !== floor) return part > floor;
	}
	return false;
}
