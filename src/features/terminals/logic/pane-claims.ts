const owners = new Map<string, symbol>();

/**
 * Claims a pane for one operation: opening, restarting, closing or removing it.
 * Each waits for the backend, so another can begin meanwhile, and the latest
 * wins. The result tells whether the pane is still the caller's. Whoever has
 * lost it stops the terminal that it started or found, and leaves the pane alone.
 */
export function claimPane(processId: string): () => boolean {
	const owner = Symbol(processId);
	owners.set(processId, owner);
	return () => owners.get(processId) === owner;
}
